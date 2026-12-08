/**
 * 候选生成的多方向规划与训练集快筛评分。
 *
 * 纯函数：不调用模型、不读写存储。方向用于让模型分头提规则；
 * 快筛评分只吃 champion/candidate 在少量训练样本上的汇总指标。
 */

/** 一轮提议探索的方向。每个方向单独调用一次提议模型，得到一份独立候选补丁。 */
export const PROPOSAL_DIRECTIONS = Object.freeze([
  {
    id: "context",
    label: "上下文与指代",
    hint: "聚焦省略的主语/宾语、指代对象、说话人归属、上下句逻辑与文档元数据；规则要说明判断依据，不确定时保留原文歧义"
  },
  {
    id: "fluency",
    label: "中文语序与自然度",
    hint: "聚焦日式语序、直译腔、过短小句、过长定语、转折/因果/条件顺序；规则要说明按语义段重组，不逐小句照搬、不按换行数量判错"
  },
  {
    id: "retrieval",
    label: "检索与术语一致性",
    hint: "聚焦检索参数（translationMemory / qaCases 条数）或术语一致性规则；不得硬编码具体术语的译法，术语以术语库和已批准资产为准"
  }
]);

export function proposalDirection(id) {
  return PROPOSAL_DIRECTIONS.find((item) => item.id === id) || null;
}

/** 快筛样本上限：再多就接近完整评测的成本，失去"先筛后测"的意义。 */
export const SCREENING_LIMITS = Object.freeze({
  maxCases: 10,
  maxHardErrorIncrease: 1,
  maxEditDistanceRegression: 0.06,
  maxQaDrop: 6
});

/**
 * 从训练轨迹里挑快筛样本：按语体/来源文件轮转，避免只拿同一类句子。
 * 返回 { id, source, humanFinal, contentType } 列表。
 */
export function selectScreeningCases(trajectories = [], { limit = SCREENING_LIMITS.maxCases } = {}) {
  // 只用人工采纳终稿，和候选训练/评测口径一致；机器稿不能用来快筛。
  const usable = (Array.isArray(trajectories) ? trajectories : []).filter((item) => item
    && String(item.source || "").trim()
    && item.humanDecision?.accepted === true
    && String(item.humanDecision?.finalTranslation || "").trim());
  const groups = new Map();
  const seen = new Set();
  for (const item of usable) {
    const sourceKey = String(item.source).replace(/\s+/gu, " ").trim();
    if (seen.has(sourceKey)) continue;
    seen.add(sourceKey);
    const bucket = String(item.contentType || item.contextPack?.contentType || "general");
    const group = groups.get(bucket) || [];
    group.push(item);
    groups.set(bucket, group);
  }
  const queues = [...groups.values()];
  const picked = [];
  let index = 0;
  while (picked.length < Math.max(1, limit) && queues.some((queue) => queue.length > index)) {
    for (const queue of queues) {
      if (picked.length >= limit) break;
      if (queue.length <= index) continue;
      const item = queue[index];
      picked.push({
        id: String(item.id || ""),
        source: String(item.source),
        humanFinal: String(item.humanDecision.finalTranslation),
        contentType: String(item.contentType || item.contextPack?.contentType || "general")
      });
    }
    index += 1;
  }
  return picked;
}

function average(values) {
  const finite = values.filter((value) => Number.isFinite(value));
  return finite.length ? finite.reduce((sum, value) => sum + value, 0) / finite.length : null;
}

/**
 * 用 champion 与候选在相同快筛样本上的指标做淘汰判断。
 * 这里只追求"别把明显更差的候选送进完整评测"，不做显著性判断。
 */
export function evaluateScreeningMetrics({ champion = null, candidate = null } = {}) {
  const championSamples = Array.isArray(champion?.samples) ? champion.samples : [];
  const candidateSamples = Array.isArray(candidate?.samples) ? candidate.samples : [];
  const failures = [];
  if (!championSamples.length || championSamples.length !== candidateSamples.length) {
    failures.push({ code: "screening_incomplete", message: "快筛样本没有成对跑完" });
    return { passed: false, failures, score: null, metrics: null };
  }
  // 翻译失败/返回空值的样本不能当作与生效版本持平：否则模型调用失败会被误判为通过。
  const failedSample = [...championSamples, ...candidateSamples].find((item) => !Number.isFinite(item.editDistance) || item.error);
  if (failedSample) {
    const reason = failedSample.error ? `（${String(failedSample.error).slice(0, 160)}）` : "";
    failures.push({ code: "screening_incomplete", message: `快筛样本没有全部成功翻译${reason}` });
    return { passed: false, failures, score: null, metrics: null };
  }
  const championEdit = average(championSamples.map((item) => item.editDistance));
  const candidateEdit = average(candidateSamples.map((item) => item.editDistance));
  const championQa = average(championSamples.map((item) => item.qaScore));
  const candidateQa = average(candidateSamples.map((item) => item.qaScore));
  const championHard = championSamples.reduce((sum, item) => sum + (Number(item.hardErrorCount) || 0), 0);
  const candidateHard = candidateSamples.reduce((sum, item) => sum + (Number(item.hardErrorCount) || 0), 0);
  const editDelta = championEdit !== null && candidateEdit !== null ? candidateEdit - championEdit : null;
  const qaDelta = championQa !== null && candidateQa !== null ? candidateQa - championQa : null;
  const hardDelta = candidateHard - championHard;
  if (hardDelta > SCREENING_LIMITS.maxHardErrorIncrease) {
    failures.push({ code: "hard_errors", message: `快筛硬错误 ${championHard} → ${candidateHard}，超过容差 +${SCREENING_LIMITS.maxHardErrorIncrease}` });
  }
  if (editDelta !== null && editDelta > SCREENING_LIMITS.maxEditDistanceRegression) {
    failures.push({ code: "edit_distance", message: `快筛编辑距离比生效版本差 ${(editDelta * 100).toFixed(1)} 个百分点` });
  }
  if (qaDelta !== null && qaDelta < -SCREENING_LIMITS.maxQaDrop) {
    failures.push({ code: "qa_score", message: `快筛 QA 分比生效版本低 ${Math.abs(qaDelta).toFixed(1)} 分` });
  }
  // 分数用于在都通过的候选里挑"最快变好"的那个：编辑距离优先，QA 次之。
  const score = (editDelta !== null ? -editDelta : 0) * 100 + (qaDelta !== null ? qaDelta : 0) * 0.1;
  return {
    passed: failures.length === 0,
    failures,
    score,
    metrics: {
      cases: championSamples.length,
      champion: { editDistance: championEdit, qaScore: championQa, hardErrors: championHard },
      candidate: { editDistance: candidateEdit, qaScore: candidateQa, hardErrors: candidateHard },
      delta: { editDistance: editDelta, qaScore: qaDelta, hardErrors: hardDelta }
    }
  };
}

/** 在多个方向的候选里挑一个：优先通过的，再按分数。 */
export function rankScreenedCandidates(candidates = []) {
  const passed = (Array.isArray(candidates) ? candidates : []).filter((item) => item?.passed === true);
  const pool = passed.length ? passed : [];
  return pool.sort((left, right) => (Number(right.score) || 0) - (Number(left.score) || 0))[0] || null;
}

/** 给自动化消息/界面用的摘要文本。 */
export function summarizeScreening(screening = null) {
  if (!screening || !Array.isArray(screening.candidates) || !screening.candidates.length) return "";
  const parts = screening.candidates.map((item) => `${item.directionLabel || item.direction || ""}${item.passed ? "通过" : "淘汰"}`);
  return `快筛 ${screening.candidates.length} 个方向：${parts.join("、")}`;
}
