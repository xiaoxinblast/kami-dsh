import { createHash } from "node:crypto";
import { learningScopeKey, selectSkillHoldoutReport, DEFAULT_MIN_EVALUATION_SAMPLES } from "./learning-engine.mjs";
import { withRuntimeCall } from "./runtime-context.mjs";

/** One serialized workflow per project; durable state lives with its champion. */
export function createLearningAutomation({ deps } = {}) {
  const pending = new Map();
  let stopped = false;

  async function advance(scope, context) {
    let data = await deps.load(scope);
    if (!data.champion) return;
    const previous = data.champion.metadata?.learningAutomation || {};
    const modelRoute = context.modelRoute || previous.modelRoute;
    const limitValue = deps.gateRevisionLimit ? Number(deps.gateRevisionLimit()) : NaN;
    const gateRevisionLimit = Number.isFinite(limitValue) ? Math.max(0, limitValue) : 5;
    const state = { ...previous, scope, canContinue: false, gateRevisionLimit, ...(modelRoute ? { modelRoute } : {}) };
    const save = async (status, message, extra = {}) => {
      const entry = { at: new Date().toISOString(), status, message };
      Object.assign(state, extra, { status, message, updatedAt: entry.at });
      state.history = [...(state.history || []), entry].slice(-20);
      await deps.save(data.champion, state);
    };
    await withRuntimeCall({ modelRoute, workspaceSnapshot: null }, async () => {
      try {
        let candidate = data.candidates.find((item) => item.parentId === data.champion.id);
        if (!candidate) {
          await save("proposing", "正在检查人工终稿并准备候选", { candidateId: "", missingSamples: 0 });
          const result = await deps.propose(scope);
          data = await deps.load(scope);
          candidate = data.candidates.find((item) => item.parentId === data.champion.id);
          if (!candidate) return save(result.lastError ? "blocked" : "waiting", result.reason || "等待人工终稿");
        }
        state.candidateId = candidate.id;
        const lineage = candidate.metadata?.evaluationRevision;
        const round = lineage?.championId === data.champion.id ? lineage.round : 0;
        state.revisionRound = round;
        const job = data.jobs.filter((item) => item.challengerId === candidate.id && item.championId === data.champion.id).at(-1);
        const manual = Boolean(job && context.continueJobId === job.jobId);
        if (job && ["queued", "running", "interrupted"].includes(job.status)) {
          if (job.status === "interrupted") await deps.resume?.(job.jobId);
          return save("evaluating", "正在后台评测，完成后自动检查门禁", { jobId: job.jobId, missingSamples: 0 });
        }
        if (job?.status === "failed" || (job?.status === "completed" && !job.result?.report)) {
          const retryAttempts = Number(state.evaluationRetryAttempts) || 0;
          if (!manual && retryAttempts < 1) {
            // 一次执行失败（进程中断、接口异常）不是候选质量的结论：清掉旧任务重新选样提交一次。
            state.evaluationRetryAttempts = retryAttempts + 1;
            Object.assign(state, { jobId: "", evaluationFingerprint: "" });
          } else if (!manual) {
            return save("blocked", job.error || "评测执行失败，自动重试已结束。可手动继续重试。", { jobId: job.jobId, canContinue: true, continueMode: "evaluation" });
          } else {
            Object.assign(state, { jobId: "", evaluationFingerprint: "", evaluationRetryAttempts: 0 });
          }
        }
        let gateRevised = false;
        if (job?.status === "completed" && job.result?.report) {
          const report = job.result.report;
          if (report?.promotable) {
            const gate = await deps.gate(scope, candidate);
            const details = { jobId: job.jobId, missingSamples: 0, ...(gate.assets ? { assets: gate.assets } : {}), ...(gate.runId ? { gateRunId: gate.runId } : {}) };
            // 门禁失败且还有失败案例：按复盘报告改一版策略，重新评测后再次门禁。
            if (gate.status !== "blocked" || !gate.revisable) {
              if (gate.status === "ready") state.gateRound = 0;
              return save(gate.status, gate.message, { ...details, ...(gate.canContinue ? { canContinue: true, continueMode: gate.continueMode || "gate" } : {}) });
            }
            const gateRound = Number(state.gateRound) || 0;
            if (gateRound >= gateRevisionLimit) {
              return save("blocked", `门禁连续 ${gateRound} 轮未通过：${gate.message}。可查看失败原因后手动继续。`, { ...details, canContinue: true, continueMode: "gate" });
            }
            await save("revising", `门禁未通过，正在按失败原因生成第 ${gateRound + 1} 份修订稿：${gate.message}`, { ...details, gateRound });
            try {
              candidate = await deps.reviseForGate(scope, data.champion, candidate, gate);
            } catch (error) {
              return save("blocked", `门禁失败后修订暂停：${error.message}`, { ...details, canContinue: true, gateRound });
            }
            state.gateRound = gateRound + 1;
            state.candidateId = candidate.id;
            state.jobId = "";
            state.evaluationFingerprint = "";
            state.gateRunId = "";
            gateRevised = true;
          }
          if (!gateRevised) {
            if (report?.status === "reject") {
              const failures = (report.gates || []).filter((item) => item.passed === false).map((item) => item.label).filter(Boolean);
              const reason = failures.join("、") || report.conclusion || "评测未通过";
              if (!manual && state.revisionAttemptJobId === job.jobId) {
                return save("blocked", previous.status === "blocked" ? previous.message : "上次生成修订稿时中断，可手动继续修订", { jobId: job.jobId, canContinue: true, continueMode: "evaluation" });
              }
              if (!manual && round >= 2) return save("blocked", `已自动修订 2 版，最新候选仍未通过：${reason}。可手动继续修订。`, { jobId: job.jobId, canContinue: true, continueMode: "evaluation" });
              await save("revising", `正在分析第 ${candidate.version || 1} 版的退步项，生成第 ${round + 1} 份修订稿：${reason}`, { jobId: job.jobId, revisionAttemptJobId: job.jobId });
              try {
                candidate = await deps.revise(scope, data.champion, candidate, job, round + 1);
              } catch (error) {
                return save("blocked", `候选修订暂停：${error.message}`, { jobId: job.jobId, canContinue: true, continueMode: "evaluation" });
              }
              Object.assign(state, { candidateId: candidate.id, revisionRound: round + 1, jobId: "", evaluationFingerprint: "", revisionAttemptJobId: "" });
            } else {
              // insufficient / inconsistent / 不稳定：不自动修订（避免把噪声或错配样本学进策略）。
              // 先自动重选一次样本（可能已有新终稿），仍不足以形成结论时转 waiting/blocked 并允许手动继续。
              const retryAttempts = Number(state.evaluationRetryAttempts) || 0;
              if (manual || retryAttempts < 1) {
                Object.assign(state, { jobId: "", evaluationFingerprint: "", evaluationRetryAttempts: retryAttempts + 1 });
              } else {
                const waiting = report?.status === "insufficient";
                return save(waiting ? "waiting" : "blocked", report?.conclusion || "评测证据不足，等待更多人工终稿后自动重试", { jobId: job.jobId, canContinue: true, continueMode: "evaluation" });
              }
            }
          }
        }
        const holdout = selectSkillHoldoutReport(data.trajectories, { scope, candidate, limit: 60, minimum: DEFAULT_MIN_EVALUATION_SAMPLES });
        const samples = holdout.samples;
        const missingSamples = Math.max(0, DEFAULT_MIN_EVALUATION_SAMPLES - samples.length);
        if (missingSamples) {
          const bucketGap = Object.entries(holdout.missingByBucket || {}).map(([bucket, count]) => `${bucket} 语体缺 ${count} 条`).join("、");
          return save("waiting", `还需 ${missingSamples} 条未参与本候选学习的人工终稿${bucketGap ? `（${bucketGap}）` : ""}，补齐后自动评测`, { sampleCount: samples.length, missingSamples, buckets: holdout.buckets, jobId: "" });
        }
        const fingerprint = createHash("sha256").update(JSON.stringify([candidate.id, data.champion.id, samples.map((item) => [item.id, item.source, item.humanDecision?.finalTranslation || item.finalTranslation])])).digest("hex");
        if (state.evaluationFingerprint === fingerprint && state.jobId) return;
        await save("evaluating", "独立样本已补齐，正在提交评测", { sampleCount: samples.length, buckets: holdout.buckets, missingSamples: 0 });
        const result = await deps.evaluate(candidate, scope);
        await save("evaluating", "正在后台评测，完成后自动检查门禁", { jobId: result.jobId, evaluationFingerprint: fingerprint });
      } catch (error) {
        await save("blocked", `自动学习暂停：${error.message}`);
      }
    });
  }

  return {
    trigger(scope, context = {}) {
      if (stopped) return Promise.resolve();
      const key = learningScopeKey(scope);
      const queued = pending.get(key);
      if (queued) {
        if (context.continueJobId && queued.manualJobId === context.continueJobId) return queued.promise;
        if (context.continueJobId) queued.manualJobId = context.continueJobId;
        Object.assign(queued, { scope, context: { ...queued.context, ...context }, dirty: true });
        return queued.promise;
      }
      const entry = { scope, context: { ...context }, dirty: true, manualJobId: context.continueJobId };
      entry.promise = Promise.resolve().then(async () => {
        while (!stopped && entry.dirty) {
          entry.dirty = false;
          const current = { ...entry.context };
          delete entry.context.continueJobId;
          await advance(entry.scope, current);
        }
      }).finally(() => { if (pending.get(key) === entry) pending.delete(key); });
      pending.set(key, entry);
      return entry.promise;
    },
    async stop() {
      stopped = true;
      await Promise.allSettled([...pending.values()].map((entry) => entry.promise));
    }
  };
}
