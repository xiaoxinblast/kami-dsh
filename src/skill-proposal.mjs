import { EVALUATION_POLICY_VERSION } from "./evaluation-policy.mjs";
/**
 * Shared challenger proposal used by both the manual "生成候选技能" button and
 * the automatic proposer. Keeps the two paths on identical logic: trajectory
 * selection, model proposal, patch merge and persistence.
 */

import { collectTrainingEvidenceIds, learningSourceKey, mergeTranslationSkillPatch } from "./learning-engine.mjs";
import { getProviderConfig, proposeSkillPatchFromGateReview, proposeTranslationSkillWithModel } from "./provider.mjs";
import { getTranslationSkill, listTranslationSkills, saveTranslationSkill } from "./store.mjs";
import { sanitizeStrategyPatch } from "./strategy-patch.mjs";
import { isDeepStrictEqual } from "node:util";

/**
 * 能作为候选技能依据的轨迹：**必须是人工采纳过的终稿**。
 *
 * 机器稿（批次刚翻完、还没回填审校）虽然也算"完成轨迹"，但它没经过人工校对，
 * 拿它当改进依据等于把还没确认的写法学进策略；评测留出集本来就只认人工终稿
 * （selectSkillHoldout），这里与它保持一致。人工采纳会重写 date_updated，
 * 所以回填过的轨迹天然排在前面。
 */
export function selectProposalTrajectories(trajectories = [], limit = 40, reserveHoldout = true, { contentType = "" } = {}) {
  const seen = new Set();
  const usable = trajectories
    .filter((item) => ["completed", "review"].includes(item.status)
      && item.humanDecision?.accepted === true
      && String(item.humanDecision?.finalTranslation || item.finalTranslation || "").trim())
    .filter((item) => {
      const key = learningSourceKey(item.source) || `id:${item.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  // 候选策略仍带语体倾向：优先用与触发 scope 同语体的终稿训练，避免拿 UI 样本
  // 学出对白规则。目标语体样本不足 10 条时退回项目全部轨迹，让候选仍能生成，
  // 评测阶段会用 trainingBuckets 判断样本是否匹配。
  const requested = String(contentType || "").trim().toLowerCase();
  const specific = requested && !["general", "auto", "all", "any", "*"].includes(requested) ? requested : "";
  const scoped = specific ? usable.filter((item) => String(item.contentType || "general").toLowerCase() === specific) : usable;
  const pool = scoped.length >= Math.min(10, usable.length) && scoped.length ? scoped : usable;
  // 优先留下 20 条独立评测材料；少量人工终稿仍可手动生成候选，后续补齐评测。
  return pool.slice(0, reserveHoldout ? Math.min(limit, Math.max(Math.min(10, pool.length), pool.length - 20)) : limit);
}

/** 训练样本覆盖的语体桶，写进候选 metadata 供评测阶段做匹配检查。 */
function trainingBucketCounts(items = []) {
  const counts = {};
  for (const item of items) {
    const bucket = String(item.contentType || item.content_type || "general") || "general";
    counts[bucket] = (counts[bucket] || 0) + 1;
  }
  return counts;
}

const FIRST_PROPOSAL_MAX_RULES = 2;
const PLACEHOLDER_RULES = new Set(["可执行规则", "整体执行指导", "示例规则", "待补充", "规则", "rule", "instruction", "placeholder"]);

/** 提示词示例文字被模型照抄时不能当成真实规则。 */
function isPlaceholderRule(value) {
  const text = String(value || "").trim().replace(/[（(][^)）]*[)）]/gu, "").trim().toLowerCase();
  return !text || PLACEHOLDER_RULES.has(text) || /^(?:可执行|示例|待补充).{0,4}$/u.test(text);
}

/** 补丁是否真的会改变运行时行为：只保留运行时实际消费的字段。 */
function strategyPatchHasEffect(patch, champion) {
  const current = champion.strategy || {};
  const currentRules = current.prompting?.additionalRules || current.additionalRules || [];
  const currentInstruction = current.prompting?.additionalInstruction || current.instruction || "";
  const nextRules = patch.prompting?.additionalRules;
  if (Array.isArray(nextRules) && JSON.stringify(nextRules) !== JSON.stringify(currentRules)) return true;
  const nextInstruction = patch.prompting?.additionalInstruction;
  if (typeof nextInstruction === "string" && nextInstruction.trim() && nextInstruction.trim() !== String(currentInstruction).trim()) return true;
  for (const key of ["translationMemory", "qaCases"]) {
    const next = patch.retrieval?.[key]?.limit;
    if (next !== undefined && Number(next) !== Number(current.retrieval?.[key]?.limit)) return true;
  }
  return patch.qa?.minimumScore !== undefined && Number(patch.qa.minimumScore) !== Number(current.qa?.minimumScore);
}

/** 去掉示例/重复规则并限制首次提议的规则条数；返回新的补丁与新增警告。 */
function normalizeProposalPatch(patch, { first = false } = {}) {
  const warnings = [];
  const next = { ...patch };
  if (next.prompting) {
    const prompting = { ...next.prompting };
    if (typeof prompting.additionalInstruction === "string" && isPlaceholderRule(prompting.additionalInstruction)) {
      warnings.push({ path: "prompting.additionalInstruction", reason: "指令是提示词示例占位符，已丢弃" });
      delete prompting.additionalInstruction;
    }
    if (Array.isArray(prompting.additionalRules)) {
      const filtered = prompting.additionalRules.filter((rule) => {
        if (isPlaceholderRule(rule)) { warnings.push({ path: "prompting.additionalRules", reason: "规则是提示词示例占位符，已丢弃" }); return false; }
        return true;
      });
      const unique = [...new Set(filtered)];
      if (unique.length !== filtered.length) warnings.push({ path: "prompting.additionalRules", reason: "重复规则已去重" });
      const limited = first ? unique.slice(0, FIRST_PROPOSAL_MAX_RULES) : unique;
      if (limited.length !== unique.length) warnings.push({ path: "prompting.additionalRules", reason: `首次候选最多 ${FIRST_PROPOSAL_MAX_RULES} 条规则，已截断` });
      if (limited.length) prompting.additionalRules = limited;
      else delete prompting.additionalRules;
    }
    if (Object.keys(prompting).length) next.prompting = prompting;
    else delete next.prompting;
  }
  return { patch: next, warnings };
}

// Keep the rule order stable. A revision can insert, remove or replace one rule.
function isSingleRuleChange(before, after) {
  if (!Array.isArray(after) || Math.abs(before.length - after.length) > 1) return false;
  if (before.length === after.length) return before.filter((rule, index) => rule !== after[index]).length === 1;
  const [longer, shorter] = before.length > after.length ? [before, after] : [after, before];
  const offset = shorter.findIndex((rule, index) => rule !== longer[index]);
  return offset < 0 || shorter.slice(offset).every((rule, index) => rule === longer[offset + index + 1]);
}

/**
 * Propose and persist a challenger for one exact scope. Throws the same 409 as
 * the manual endpoint when no usable trajectory exists.
 */
export async function proposeChallengerSkill({ scope, champion, trajectories = [], revision, loadSelected, resolveLayouts, promptVersion = "kami-translation-v1" }) {
  const previous = revision?.candidate;
  const historicalIds = new Set(previous?.evidenceIds || []);
  const training = previous ? trajectories.filter((item) => historicalIds.has(item.id)) : trajectories;
  const selected = selectProposalTrajectories(training, 40, !previous, { contentType: scope.contentType });
  const usable = loadSelected ? await loadSelected(selected) : selected;
  if (!usable.length) {
    const error = new Error("当前范围还没有人工采纳的终稿：先回填审校结果或在质检里人工采纳，机器稿不能作为生成候选技能的依据");
    error.statusCode = 409;
    throw error;
  }
  const trainingBuckets = { ...(previous?.metadata?.trainingBuckets || {}), ...trainingBucketCounts(usable) };
  // 候选 scope 是项目级/通用语体时，按训练主桶回填候选语体：否则评测会按 general
  // 取样本，和训练主桶（如 dialogue）对不上，白白报「语体不一致」。语体只是标签，
  // 学习身份仍按 locale × project。
  const scopeBucket = String(scope.contentType || "general").trim().toLowerCase();
  const specificTrainingBuckets = Object.entries(trainingBuckets)
    .filter(([bucket]) => !["general", "auto", "all", "any", "*"].includes(String(bucket).trim().toLowerCase()))
    .sort((left, right) => right[1] - left[1]);
  const trainingTotal = Object.values(trainingBuckets).reduce((sum, count) => sum + Number(count || 0), 0);
  const mainTrainingBucket = specificTrainingBuckets[0];
  const inferredContentType = ["general", "auto", "all", "any", "*"].includes(scopeBucket)
    && mainTrainingBucket && trainingTotal && mainTrainingBucket[1] / trainingTotal >= 0.6
    ? mainTrainingBucket[0]
    : scope.contentType;
  const candidateScope = inferredContentType && inferredContentType !== scope.contentType
    ? { ...scope, contentType: inferredContentType }
    : scope;
  const trainingEvidenceIds = previous ? previous.evidenceIds || [] : collectTrainingEvidenceIds(usable);
  const trainingSources = previous
    ? [...new Set([...(previous.metadata?.trainingSources || []), ...training.map((item) => item.source).filter(Boolean)])]
    : usable.map((item) => item.source).filter(Boolean);
  const evaluationFeedback = previous && {
    failedVersion: previous.version, failedStrategy: previous.strategy,
    ...(revision.report.structure ? { structureByRound: revision.report.structure } : {}),
    failedGates: (revision.report.gates || []).filter((gate) => gate.passed === false).map(({ id, label, detail }) => ({ id, label, detail })),
    // Older line-count metrics used strict source parity. Only the recomputed summary can diagnose those samples.
    metrics: (revision.report.metrics || []).filter(metric => revision.report.reproducibility?.policyVersion === EVALUATION_POLICY_VERSION || !["firstLineBreakErrors", "finalLineBreakErrors"].includes(metric.key)).map(({ key, champion, candidate, delta }) => ({ key, champion, candidate, delta }))
  };
  const layouts = resolveLayouts ? await resolveLayouts(scope, usable) : {};
  const examples = usable.map(item => layouts[item.id] ? { ...item, lineLayout: layouts[item.id] } : item);
  const proposed = await proposeTranslationSkillWithModel({ ...scope, champion: { id: champion.id, name: champion.name, version: champion.version, strategy: champion.strategy }, trajectories: examples, evaluationFeedback });
  // 模型返回的策略补丁是不可信输入：白名单校验、数值夹紧、长度截断与注入特征拦截。
  const sanitized = sanitizeStrategyPatch(proposed.strategyPatch);
  const normalized = normalizeProposalPatch(sanitized.patch, { first: !previous });
  const proposalWarnings = [...sanitized.warnings, ...normalized.warnings];
  const warningSummary = proposalWarnings.length
    ? `（已丢弃/修正：${proposalWarnings.slice(0, 3).map((item) => `${item.path} ${item.reason}`).join("；")}${proposalWarnings.length > 3 ? " …" : ""}）`
    : "";
  const rejectProposal = (message) => {
    const error = new Error(`${message}${warningSummary}`);
    error.statusCode = 409;
    return error;
  };
  if (!Object.keys(sanitized.patch).length) {
    // 模型输出整体结构不合法（例如 strategyPatch 是字符串、规则不是数组）：
    // 与"补丁没有行为差异"分开报，才看得出该修提示词、解析还是规则质量。
    throw rejectProposal("模型返回的策略补丁未通过白名单校验（结构或类型不合法），已拒绝生成候选");
  }
  if (!Object.keys(normalized.patch).length) {
    throw rejectProposal("模型返回的策略补丁净化后为空（规则可能全是示例、占位符或重复），已拒绝生成候选");
  }
  if (!previous && !strategyPatchHasEffect(normalized.patch, champion)) {
    throw rejectProposal("模型返回的补丁与当前策略一致，没有产生运行时行为差异，已拒绝生成候选");
  }
  if (previous) {
    const rules = normalized.patch.prompting?.additionalRules;
    const existing = champion.strategy?.prompting?.additionalRules || champion.strategy?.additionalRules || [];
    const problems = [];
    if (Object.keys(normalized.patch).length !== 1) problems.push(`修订只能包含 prompting 区块（实际：${Object.keys(normalized.patch).join("、")}）`);
    else if (Object.keys(normalized.patch.prompting || {}).length !== 1) problems.push(`修订只能返回 prompting.additionalRules（实际：${Object.keys(normalized.patch.prompting || {}).join("、") || "空"}）`);
    else if (!isSingleRuleChange(existing, rules)) problems.push(`规则列表必须相对生效版本只增删或修改一条（${existing.length} 条 → ${Array.isArray(rules) ? rules.length : 0} 条）`);
    else if (new Set(rules).size !== rules.length) problems.push("规则列表存在重复条目");
    if (proposalWarnings.length) problems.push("补丁含被丢弃或修正的字段，修订稿必须只改一条规则");
    if (problems.length) throw rejectProposal(`修订补丁不合规，已拒绝生成候选：${problems.join("；")}`);
  }
  const engineChampion = {
    id: champion.id,
    version: champion.version,
    status: champion.status,
    scope,
    name: champion.name,
    description: champion.description,
    strategy: champion.strategy || {},
    metadata: previous ? {} : champion.metadata || {}
  };
  const lineage = previous?.metadata?.evaluationRevision;
  const lastRevision = lineage?.championId === champion.id ? lineage : null;
  const evaluationRevision = previous && {
    championId: champion.id,
    previousId: previous.id,
    previousVersion: previous.version,
    jobId: revision.jobId,
    round: revision.round,
    excludedCaseIds: [...new Set([...(lastRevision?.excludedCaseIds || []), ...revision.holdout.map(item => item.id)])],
    excludedSources: [...new Set([...(lastRevision?.excludedSources || []), ...revision.holdout.map(item => item.source)])]
  };
  const merged = mergeTranslationSkillPatch(engineChampion, {
    name: proposed.name,
    description: proposed.reason,
    changeReason: proposed.reason,
    strategy: normalized.patch,
    metadata: { generatedBy: getProviderConfig().model, trainingSources, trainingBuckets, trainingContentType: String(candidateScope.contentType || ""), ...(evaluationRevision ? { evaluationRevision } : {}), ...(proposalWarnings.length ? { sanitization: { warnings: proposalWarnings, sanitizedAt: new Date().toISOString() } } : {}) }
  });
  if (previous) {
    if (isDeepStrictEqual(merged.strategy, previous.strategy)) throw new Error("修订稿与失败候选的策略相同，已跳过重复评测");
    const [currentChampion, siblings] = await Promise.all([getTranslationSkill(champion.id), listTranslationSkills({ ...scope, limit: 500 })]);
    const currentCandidate = siblings.find(item => item.parentId === champion.id && ["draft", "challenger"].includes(item.status));
    if (siblings.some(item => item.metadata?.evaluationRevision?.championId === champion.id && isDeepStrictEqual(merged.strategy, item.strategy))) {
      throw new Error("这份修订策略已经生成过，已跳过重复评测");
    }
    if (currentChampion?.status !== "champion" || currentCandidate?.id !== previous.id) throw new Error("生效版本或候选已更换，请查看当前学习进度");
  }
  return saveTranslationSkill({
    ...candidateScope,
    name: merged.name,
    description: merged.description,
    changeReason: merged.changeReason,
    version: merged.version,
    parentId: champion.id,
    status: "challenger",
    strategy: merged.strategy,
    metadata: merged.metadata,
    // Every trajectory sent to the proposal model is training evidence. Keep
    // the complete set so none of it can later leak into the holdout pool.
    evidenceIds: trainingEvidenceIds,
    promptVersion,
    metrics: {}
  });
}

/**
 * 门禁失败复盘驱动的候选技能：输入是复盘报告 + 失败案例（含人工终稿），
 * 输出走与轨迹提炼**完全相同**的净化、合并与落库路径，只是证据换成了失败案例。
 *
 * 证据口径：喂给模型的失败案例对应哪些轨迹，就登记哪些轨迹 id，
 * 这样它们之后同样不会回流进留出集。
 */
export async function proposeChallengerFromGateReview({ scope, champion, review = {}, cases = [], evidenceIds = [], runId = "", promptVersion = "kami-translation-v1" }) {
  if (!Array.isArray(cases) || !cases.length) {
    const error = new Error("这次门禁没有失败样本，没有可用于改写的依据");
    error.statusCode = 409;
    throw error;
  }
  const proposed = await proposeSkillPatchFromGateReview({
    ...scope,
    champion,
    review,
    cases
  });
  // 模型返回的策略补丁是不可信输入：白名单校验、数值夹紧、长度截断与注入特征拦截。
  const sanitized = sanitizeStrategyPatch(proposed.strategyPatch);
  const normalized = normalizeProposalPatch(sanitized.patch, { first: true });
  const proposalWarnings = [...sanitized.warnings, ...normalized.warnings];
  if (!Object.keys(normalized.patch).length || !strategyPatchHasEffect(normalized.patch, champion)) {
    const error = new Error("模型返回的补丁没有产生运行时行为差异（只有示例、占位符或无效规则），已拒绝生成候选");
    error.statusCode = 409;
    throw error;
  }
  const engineChampion = {
    id: champion.id,
    version: champion.version,
    status: champion.status,
    scope,
    name: champion.name,
    description: champion.description,
    strategy: champion.strategy || {},
    metadata: champion.metadata || {}
  };
  const sanitizationMetadata = sanitized.warnings.length
    ? { sanitization: { warnings: sanitized.warnings, sanitizedAt: new Date().toISOString() } }
    : {};
  const merged = mergeTranslationSkillPatch(engineChampion, {
    name: proposed.name,
    description: proposed.reason,
    changeReason: proposed.reason,
    strategy: normalized.patch,
    metadata: {
      generatedBy: getProviderConfig().model,
      gateReview: { runId: String(runId || ""), patterns: (review?.patterns || []).map((pattern) => pattern.label).slice(0, 20) },
      ...(proposalWarnings.length ? { sanitization: { warnings: proposalWarnings, sanitizedAt: new Date().toISOString() } } : sanitizationMetadata)
    }
  });
  return saveTranslationSkill({
    ...scope,
    name: merged.name,
    description: merged.description,
    changeReason: merged.changeReason,
    version: merged.version,
    parentId: champion.id,
    status: "challenger",
    strategy: merged.strategy,
    metadata: merged.metadata,
    evidenceIds: [...new Set((Array.isArray(evidenceIds) ? evidenceIds : []).map(String).filter(Boolean))].slice(0, 100),
    promptVersion,
    metrics: {}
  });
}
