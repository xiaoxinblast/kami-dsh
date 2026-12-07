/**
 * Kami translation learning engine.
 *
 * This module deliberately has no store, provider, clock, or random dependency.
 * Every exported operation is a pure function over JSON-compatible values so it
 * can be used by HTTP services, background jobs, CLIs, and tests alike.
 */

import {
  clusterBootstrapDelta,
  groupPairedCases,
  minimumDetectableEffect,
  pairedBinaryTable,
  pairedWinRate,
  nonInferiority
} from "./evaluation-stats.mjs";

export const LEARNING_ENGINE_SCHEMA_VERSION = 2;
export const DEFAULT_MIN_EVALUATION_SAMPLES = 20;
// 配对差值的置信区间整体越过 margin 才算回退；单点点估计的微小波动不再一票否决。
// 编辑距离是 0..1 的归一化值，0.01 = 1 个百分点。
export const DEFAULT_MAXIMUM_EDIT_DISTANCE_REGRESSION = 0.01;
/** 预注册的配对非劣性判定参数：与评测 policy 版本一起固定，不随单次评测调整。 */
export const DEFAULT_PAIRED_GUARDRAILS = Object.freeze({
  qaScoreMargin: 2,
  editDistanceMargin: DEFAULT_MAXIMUM_EDIT_DISTANCE_REGRESSION,
  acceptanceMargin: 0.02,
  hardErrorTolerance: 1,
  mandatoryTermMargin: 0.005,
  maximumCostRegression: 0.2,
  maximumLatencyRegression: 0.25,
  minimumQaGain: 0.5,
  minimumEditDistanceGain: 0.005,
  minimumAcceptanceGain: 0.01,
  minimumWinRate: 0.6,
  minimumCoverage: 0.8,
  significance: 0.05,
  bootstrapRepetitions: 10_000
});

const SCOPE_FIELDS = ["locale", "contentType", "domain", "project"];
/**
 * 作用域身份只由「语言 × 项目」决定：语体与领域已经降级为参考标签，
 * 不再参与隔离（旧数据里它们仍然照原样保留与展示）。
 */
const SCOPE_IDENTITY_FIELDS = ["locale", "project"];
const SCOPE_LABEL_DEFAULT = "general";
const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const ALLOWED_PATCH_KEYS = new Set(["scope", "name", "description", "strategy", "changeReason", "metadata"]);

const DEFAULT_STRATEGY_TEMPLATE = {
  segmentation: {
    unit: "sentence_or_semantic_paragraph",
    preserveStructure: true,
    preserveProtectedTokens: true
  },
  context: {
    includePreviousSegments: 2,
    includeNextSegments: 1,
    includeDocumentMetadata: true
  },
  retrieval: {
    exactScopeOnly: true,
    requiredTerms: { enabled: true, limit: 100 },
    translationMemory: { enabled: true, limit: 5 },
    qaCases: { enabled: true, limit: 3 },
    styleProfile: { enabled: true, limit: 1 },
    // 参考资料按需查询：出厂值听参数设置；技能里的值一旦偏离出厂值（评测晋升的结果）就以技能为准。
    referenceMaterials: { enabled: true, limit: 4 }
  },
  terminology: {
    enforceRequired: true,
    surfacePotentialMatches: true,
    blockForbiddenTranslations: true
  },
  prompting: {
    preserveMeaningBeforeFluency: true,
    useNeighborContext: true,
    useApprovedAssetsOnly: true
  },
  qa: {
    enabled: true,
    minimumScore: 90,
    blockOnHardError: true,
    maximumRevisionAttempts: 2
  }
};

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (!isPlainObject(value)) return value;
  const output = {};
  for (const [key, child] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(key)) throw new TypeError(`不安全的对象字段：${key}`);
    output[key] = cloneJson(child);
  }
  return output;
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

export const DEFAULT_TRANSLATION_STRATEGY = deepFreeze(cloneJson(DEFAULT_STRATEGY_TEMPLATE));

function requireScopePart(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError(`学习作用域缺少 ${field}`);
  }
  const normalized = value.trim();
  if (["*", "all", "any", "auto"].includes(normalized.toLowerCase())) {
    throw new TypeError(`学习作用域 ${field} 不允许使用通配值：${normalized}`);
  }
  return normalized;
}

/** 语体/领域是标签：缺省、空串或 "auto" 一律回落 general，不再当作必填项。 */
function scopeLabel(value, field) {
  if (typeof value !== "string" || !value.trim()) return SCOPE_LABEL_DEFAULT;
  const normalized = value.trim();
  if (["*", "all", "any", "auto"].includes(normalized.toLowerCase())) return SCOPE_LABEL_DEFAULT;
  return requireScopePart(normalized, field);
}

/**
 * Normalize the learning scope. 身份维度是 locale × project；contentType 与 domain
 * 仍然保留在返回对象里（供展示、排序加权与写入标签用），但不参与相等判断。
 */
export function normalizeLearningScope(scope) {
  if (!isPlainObject(scope)) throw new TypeError("学习作用域必须是对象");
  return Object.freeze(Object.fromEntries(SCOPE_FIELDS.map((field) => [
    field,
    SCOPE_IDENTITY_FIELDS.includes(field) ? requireScopePart(scope[field], field) : scopeLabel(scope[field], field)
  ])));
}

export function learningScopeKey(scope) {
  const normalized = normalizeLearningScope(scope);
  return SCOPE_IDENTITY_FIELDS.map((field) => encodeURIComponent(normalized[field])).join("::");
}

export function scopesEqual(left, right) {
  try {
    const a = normalizeLearningScope(left);
    const b = normalizeLearningScope(right);
    return SCOPE_IDENTITY_FIELDS.every((field) => a[field] === b[field]);
  } catch {
    return false;
  }
}

export function assertExactLearningScope(expected, actual, label = "数据") {
  const expectedScope = normalizeLearningScope(expected);
  const actualScope = normalizeLearningScope(actual);
  if (!SCOPE_IDENTITY_FIELDS.every((field) => expectedScope[field] === actualScope[field])) {
    throw new RangeError(`${label}作用域不一致：期望 ${learningScopeKey(expectedScope)}，实际 ${learningScopeKey(actualScope)}`);
  }
  return actualScope;
}

/** Alternate which variant runs first for each holdout case to avoid order bias. */
export function pairedBenchmarkOrder(caseIndex) {
  const index = Number(caseIndex);
  if (!Number.isInteger(index) || index < 0) throw new TypeError("评测样本序号必须是非负整数");
  return index % 2 === 0 ? ["champion", "challenger"] : ["challenger", "champion"];
}

/** Record the complete model input set, never only the IDs highlighted by the model. */
export function collectTrainingEvidenceIds(trajectories) {
  if (!Array.isArray(trajectories)) throw new TypeError("训练轨迹必须是数组");
  return [...new Set(trajectories.map((item) => String(item?.id || "")).filter(Boolean))];
}

export function learningSourceKey(source) {
  return String(source || "").normalize("NFKC").trim().replace(/\s+/gu, " ");
}

export function isCompletedHumanFinal(item) {
  // 只认人工采纳且带明确人工终稿的轨迹：旧数据里有 accepted=true 但没有
  // finalTranslation 的路径（机器修订稿），它不能当训练依据，更不能当评测 gold。
  return item?.status === "completed" && item.humanDecision?.accepted === true
    && Boolean(String(item.humanDecision.finalTranslation || "").trim());
}

/** 学习资产是项目级身份，但候选策略仍有语体倾向；用标签做评测分桶。 */
const SCOPE_LABEL_SPECIFIC = new Set(["general", "auto", "all", "any", "*"]);

function learningBucket(item) {
  const label = String(item?.contentType || item?.content_type || "general").trim() || "general";
  return label;
}

function countBuckets(items = []) {
  const counts = {};
  for (const item of items) {
    const bucket = learningBucket(item);
    counts[bucket] = (counts[bucket] || 0) + 1;
  }
  return counts;
}

/** 候选训练时覆盖的语体桶；旧候选没有记录时返回空。 */
function candidateTrainingBuckets(candidate) {
  const buckets = candidate?.metadata?.trainingBuckets;
  if (!buckets || typeof buckets !== "object") return {};
  return Object.fromEntries(Object.entries(buckets).map(([bucket, count]) => [String(bucket), Math.max(0, Number(count) || 0)]).filter(([, count]) => count > 0));
}

/** 目标语体：只看候选训练时实际覆盖的语体桶；没有训练记录的旧候选保持旧行为。 */
function requestedEvaluationBuckets(candidate) {
  const training = candidateTrainingBuckets(candidate);
  const specific = Object.entries(training).filter(([bucket]) => !SCOPE_LABEL_SPECIFIC.has(bucket)).sort((left, right) => right[1] - left[1]);
  if (!specific.length) return null;
  const total = Object.values(training).reduce((sum, count) => sum + count, 0);
  const [main, count] = specific[0];
  // 主桶占多数时才把评测收窄到它；混合训练仍按分桶配额全量评估，避免只测少数派。
  return total && count / total >= 0.6 ? new Set([main]) : null;
}

function stratifiedByBucket(items, buckets, limit) {
  if (!buckets?.size || !limit) return items.slice(0, limit);
  const grouped = new Map();
  for (const item of items) {
    const bucket = learningBucket(item);
    if (!grouped.has(bucket)) grouped.set(bucket, []);
    grouped.get(bucket).push(item);
  }
  const selected = [];
  const used = new Set();
  // 先按桶轮转，保证每个目标桶都有代表；轮转完再按原顺序补足。
  let progressed = true;
  while (selected.length < limit && progressed) {
    progressed = false;
    for (const bucket of buckets) {
      const queue = grouped.get(bucket);
      if (!queue?.length) continue;
      const item = queue.shift();
      if (!item || used.has(item.id)) continue;
      used.add(item.id);
      selected.push(item);
      progressed = true;
      if (selected.length >= limit) break;
    }
  }
  for (const item of items) {
    if (selected.length >= limit) break;
    if (used.has(item.id)) continue;
    selected.push(item);
    used.add(item.id);
  }
  return selected;
}

/**
 * Build a human-approved holdout that strictly excludes every training trajectory.
 * 先按候选的目标语体收窄，再按训练桶比例分层，避免「训练 dialogue、评测 ui」
 * 这种时间片错配；返回缺口信息，让自动链路能说清缺哪种语体的终稿。
 */
export function selectSkillHoldoutReport(trajectories, {
  scope,
  candidate,
  trainingEvidenceIds = candidate?.evidenceIds || [],
  trainingSources = candidate?.metadata?.trainingSources || [],
  limit = 60,
  minimum = 0
} = {}) {
  if (!Array.isArray(trajectories)) throw new TypeError("候选留出轨迹必须是数组");
  const normalizedScope = normalizeLearningScope(scope);
  const lineage = candidate?.metadata?.evaluationRevision;
  const revision = lineage && lineage.championId === candidate.parentId ? lineage : null;
  const training = new Set([...(Array.isArray(trainingEvidenceIds) ? trainingEvidenceIds : []), ...(revision?.excludedCaseIds || [])].map(String));
  const excludedSources = new Set([...trainingSources, ...(revision?.excludedSources || []), ...trajectories.filter((item) => training.has(String(item?.id))).map((item) => item.source)].map(learningSourceKey).filter(Boolean));
  const seen = new Set();
  const maximum = Math.max(1, Math.trunc(finiteNumber(limit) ?? 60));
  const eligible = trajectories.filter((item) => item
    && !training.has(String(item.id || ""))
    && scopesEqual(normalizedScope, item.scope || item)
    && isCompletedHumanFinal(item))
    .filter((item) => {
      const key = learningSourceKey(item.source) || `id:${item.id}`;
      if (excludedSources.has(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const requested = requestedEvaluationBuckets(candidate);
  const scoped = requested ? eligible.filter((item) => requested.has(learningBucket(item))) : eligible;
  // 目标语体有样本时只用它们；不足也不混入其他语体，缺口交给调用方等待新终稿。
  // 只有目标语体一条都没有时才退回全量，避免旧候选完全无法评测。
  const pool = scoped.length ? scoped : eligible;
  const selected = stratifiedByBucket(pool, requested, maximum);
  const selectedBuckets = countBuckets(selected);
  const eligibleBuckets = countBuckets(pool);
  const minimumSize = Math.max(0, Math.trunc(Number(minimum) || 0));
  const missing = Math.max(0, minimumSize - selected.length);
  const missingByBucket = {};
  if (requested) {
    for (const bucket of requested) {
      const wanted = Math.ceil(minimumSize / requested.size);
      const have = selectedBuckets[bucket] || 0;
      if (have < wanted) missingByBucket[bucket] = wanted - have;
    }
  }
  return {
    samples: selected,
    buckets: selectedBuckets,
    eligibleBuckets,
    requestedBuckets: requested ? [...requested] : [],
    trainingBuckets: candidateTrainingBuckets(candidate),
    missing,
    missingByBucket
  };
}

/** 兼容旧调用：只返回样本数组。 */
export function selectSkillHoldout(trajectories, options = {}) {
  return selectSkillHoldoutReport(trajectories, options).samples;
}

/**
 * Validate that a candidate still belongs to the current champion generation.
 * When an evaluation is required, it must be the promotion result for these
 * exact two skill IDs and the same four-dimensional scope.
 */
export function validateCandidatePromotionState({ candidate, currentChampion, evaluation = null, requireEvaluation = false } = {}) {
  const reasons = [];
  let scope = null;
  if (!isPlainObject(candidate)) reasons.push("候选技能不存在");
  if (!isPlainObject(currentChampion)) reasons.push("当前生效版本不存在");
  if (isPlainObject(candidate)) {
    try { scope = normalizeLearningScope(candidate.scope || candidate); } catch (error) { reasons.push(`候选作用域无效：${error.message}`); }
    if (!["challenger", "draft"].includes(candidate.status)) reasons.push(`候选状态必须是 challenger 或 draft，当前为 ${candidate.status || "未知"}`);
  }
  if (isPlainObject(currentChampion)) {
    if (currentChampion.status !== "champion") reasons.push(`当前基准状态不是生效版本：${currentChampion.status || "未知"}`);
    if (scope && !scopesEqual(scope, currentChampion.scope || currentChampion)) reasons.push("候选与当前生效版本作用域不一致");
  }
  if (isPlainObject(candidate) && isPlainObject(currentChampion) && String(candidate.parentId || "") !== String(currentChampion.id || "")) {
    reasons.push("候选父版本已不是当前生效版本");
  }
  if (requireEvaluation || evaluation) {
    if (!isPlainObject(evaluation)) {
      reasons.push("缺少最新晋升评测");
    } else {
      if (scope && !scopesEqual(scope, evaluation.scope || evaluation)) reasons.push("晋升评测作用域与候选不一致");
      if (String(evaluation.championSkillId || "") !== String(currentChampion?.id || "")) reasons.push("晋升评测对应的生效版本已过期");
      if (String(evaluation.challengerSkillId || "") !== String(candidate?.id || "")) reasons.push("晋升评测不属于当前候选");
      if (evaluation.decision !== "promote" || evaluation.report?.promotable !== true) reasons.push("最新评测未通过完整晋升门禁");
    }
  }
  return { valid: reasons.length === 0, reasons, scope };
}

function mergePlainObject(base, patch) {
  if (!isPlainObject(patch)) return cloneJson(patch);
  const output = isPlainObject(base) ? cloneJson(base) : {};
  for (const [key, value] of Object.entries(patch)) {
    if (UNSAFE_KEYS.has(key)) throw new TypeError(`不安全的补丁字段：${key}`);
    output[key] = isPlainObject(value) ? mergePlainObject(output[key], value) : cloneJson(value);
  }
  return output;
}

/** Create a deterministic v1 skill. Callers provide IDs; this layer never uses clocks or randomness. */
export function createDefaultTranslationSkill({ id = "", scope, name = "", description = "", strategy = {} } = {}) {
  const normalizedScope = normalizeLearningScope(scope);
  if (!isPlainObject(strategy)) throw new TypeError("strategy 必须是对象");
  const resolvedId = String(id || `translation-skill:${learningScopeKey(normalizedScope)}:v1`);
  return {
    schemaVersion: LEARNING_ENGINE_SCHEMA_VERSION,
    id: resolvedId,
    parentId: "",
    version: 1,
    status: "champion",
    scope: cloneJson(normalizedScope),
    name: String(name || `${normalizedScope.locale} · ${normalizedScope.contentType} · ${normalizedScope.project}`),
    description: String(description || "Kami 默认翻译策略"),
    strategy: mergePlainObject(DEFAULT_TRANSLATION_STRATEGY, strategy),
    changeReason: "初始默认策略",
    metadata: {}
  };
}

/**
 * Merge an agent-proposed patch into a champion without mutating either input.
 * Scope and lifecycle fields are immutable; the result is always a challenger.
 */
export function mergeTranslationSkillPatch(champion, patch, { candidateId = "" } = {}) {
  if (!isPlainObject(champion) || !isPlainObject(champion.strategy)) {
    throw new TypeError("champion 必须是有效的 translation skill");
  }
  const championScope = normalizeLearningScope(champion.scope);
  if (!isPlainObject(patch)) throw new TypeError("候选补丁必须是对象");
  for (const key of Object.keys(patch)) {
    if (UNSAFE_KEYS.has(key)) throw new TypeError(`不安全的补丁字段：${key}`);
    if (!ALLOWED_PATCH_KEYS.has(key)) throw new TypeError(`候选补丁不允许修改字段：${key}`);
  }
  if (patch.scope) assertExactLearningScope(championScope, patch.scope, "候选技能");
  if (patch.strategy !== undefined && !isPlainObject(patch.strategy)) {
    throw new TypeError("候选 strategy 补丁必须是对象");
  }

  const version = Math.max(1, Number(champion.version) || 1) + 1;
  const id = String(candidateId || `${champion.id || `translation-skill:${learningScopeKey(championScope)}`}@candidate-v${version}`);
  return {
    schemaVersion: LEARNING_ENGINE_SCHEMA_VERSION,
    id,
    parentId: String(champion.id || ""),
    version,
    status: "challenger",
    scope: cloneJson(championScope),
    name: String(patch.name ?? champion.name ?? ""),
    description: String(patch.description ?? champion.description ?? ""),
    strategy: mergePlainObject(champion.strategy, patch.strategy || {}),
    changeReason: String(patch.changeReason || "候选策略补丁"),
    metadata: mergePlainObject(champion.metadata || {}, patch.metadata || {})
  };
}

function finiteNumber(value) {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function codePoints(text) {
  return [...String(text ?? "")];
}

/** Unicode-code-point Levenshtein distance normalized to 0..1. */
/**
 * 技能策略与设置面板的优先级。
 *
 * 每个作用域的 champion 技能里都存着一份策略，新建时用的是出厂值。直接
 * `skill.limit || setting` 会让出厂值（truthy）永远短路掉面板设置——面板看着
 * 能改，实际一点用没有。反过来让面板无条件压过技能，又会把学习循环真正调出来
 * 的参数吞掉。
 *
 * 所以按"是否被动过"区分：技能里的值仍等于出厂值 = 学习循环没碰过它，听面板的；
 * 已经偏离出厂值 = 是评测晋升后的结果，尊重技能。
 */
export function effectiveStrategyValue(skillValue, factoryDefault, settingValue) {
  // Number(null) 和 Number("") 都是 0，而 0 是这里的合法取值（最大修订轮数设 0
  // 表示不自动修订），所以"没有这一项"必须在数值判断之前先排除掉。
  const blank = skillValue === null || skillValue === undefined || skillValue === "";
  const skill = blank ? Number.NaN : Number(skillValue);
  if (!Number.isFinite(skill)) return settingValue;
  return skill === Number(factoryDefault) ? settingValue : skill;
}

export function normalizedEditDistance(left, right) {
  const a = codePoints(left);
  const b = codePoints(right);
  if (!a.length && !b.length) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let row = 1; row <= a.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= b.length; column += 1) {
      current[column] = Math.min(
        current[column - 1] + 1,
        previous[column] + 1,
        previous[column - 1] + (a[row - 1] === b[column - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[b.length] / Math.max(a.length, b.length);
}

function hardErrorCount(value) {
  const explicit = finiteNumber(value?.hardErrorCount);
  if (explicit !== null) return Math.max(0, Math.trunc(explicit));
  if (Array.isArray(value?.hardErrors)) return value.hardErrors.length;
  return null;
}

function termCounts(value) {
  const explicitTotal = finiteNumber(value?.requiredTermTotal);
  const explicitHits = finiteNumber(value?.requiredTermHits);
  if (explicitTotal !== null && explicitHits !== null) {
    const total = Math.max(0, Math.trunc(explicitTotal));
    return { total, hits: clamp(Math.trunc(explicitHits), 0, total) };
  }
  if (Array.isArray(value?.requiredTerms)) {
    const total = value.requiredTerms.length;
    const hits = value.requiredTerms.filter((item) => item === true || item?.correct === true || item?.adopted === true || item?.matched === true).length;
    return { total, hits };
  }
  return null;
}

function editDistanceFromSample(sample) {
  const explicit = finiteNumber(sample?.humanEditDistance);
  if (explicit !== null) return clamp(explicit, 0, 1);
  const finalText = sample?.humanFinalTranslation ?? sample?.finalTranslation;
  const outputText = sample?.translation ?? sample?.candidateTranslation;
  if (typeof finalText === "string" && typeof outputText === "string") {
    return normalizedEditDistance(outputText, finalText);
  }
  return null;
}

function numericField(sample, names, { minimum = -Infinity, maximum = Infinity } = {}) {
  for (const name of names) {
    const value = finiteNumber(sample?.[name]);
    if (value !== null) return clamp(value, minimum, maximum);
  }
  return null;
}

function average(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function percentile(values, percentage) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.max(0, Math.ceil(percentage * ordered.length) - 1)];
}

function coverage(count, total) {
  return total ? count / total : 0;
}

/** Calculate all benchmark metrics for one skill on one exact scope. */
export function calculateSkillEvaluationMetrics(samples, { scope, minSamples = DEFAULT_MIN_EVALUATION_SAMPLES } = {}) {
  const normalizedScope = normalizeLearningScope(scope);
  if (!Array.isArray(samples)) throw new TypeError("评测样本必须是数组");
  const minimum = Math.max(1, Math.trunc(finiteNumber(minSamples) ?? DEFAULT_MIN_EVALUATION_SAMPLES));
  samples.forEach((sample, index) => {
    if (!isPlainObject(sample)) throw new TypeError(`评测样本 ${index + 1} 必须是对象`);
    if (sample.scope) assertExactLearningScope(normalizedScope, sample.scope, `评测样本 ${index + 1} `);
  });

  let requiredTermHits = 0;
  let requiredTermTotal = 0;
  let termObserved = 0;
  const hardErrors = [];
  const qaScores = [];
  const editDistances = [];
  const humanAccepted = [];
  const costs = [];
  const latencies = [];

  for (const sample of samples) {
    const terms = termCounts(sample);
    if (terms) {
      termObserved += 1;
      requiredTermHits += terms.hits;
      requiredTermTotal += terms.total;
    }
    const errors = hardErrorCount(sample);
    if (errors !== null) hardErrors.push(errors);
    const qa = numericField(sample, ["qaScore"], { minimum: 0, maximum: 100 });
    if (qa !== null) qaScores.push(qa);
    const edit = editDistanceFromSample(sample);
    if (edit !== null) editDistances.push(edit);
    if (typeof sample.humanAccepted === "boolean") humanAccepted.push(sample.humanAccepted ? 1 : 0);
    const cost = numericField(sample, ["cost", "costUsd"], { minimum: 0 });
    if (cost !== null) costs.push(cost);
    const latency = numericField(sample, ["latencyMs"], { minimum: 0 });
    if (latency !== null) latencies.push(latency);
  }

  const hardErrorTotal = hardErrors.reduce((sum, value) => sum + value, 0);
  const result = {
    scope: cloneJson(normalizedScope),
    scopeKey: learningScopeKey(normalizedScope),
    sampleSize: samples.length,
    minimumSampleSize: minimum,
    status: samples.length < minimum ? "insufficient" : "ready",
    mandatoryTermAccuracy: requiredTermTotal ? requiredTermHits / requiredTermTotal : null,
    requiredTermHits,
    requiredTermTotal,
    hardErrorCount: hardErrors.length ? hardErrorTotal : null,
    hardErrorsPerSample: hardErrors.length ? hardErrorTotal / hardErrors.length : null,
    hardErrorFreeRate: hardErrors.length ? hardErrors.filter((value) => value === 0).length / hardErrors.length : null,
    qaScore: average(qaScores),
    humanEditDistance: average(editDistances),
    humanAcceptanceRate: average(humanAccepted),
    cost: {
      total: costs.length ? costs.reduce((sum, value) => sum + value, 0) : null,
      average: average(costs)
    },
    latencyMs: {
      average: average(latencies),
      p95: percentile(latencies, 0.95)
    },
    coverage: {
      mandatoryTerms: coverage(termObserved, samples.length),
      hardErrors: coverage(hardErrors.length, samples.length),
      qaScore: coverage(qaScores.length, samples.length),
      humanEditDistance: coverage(editDistances.length, samples.length),
      humanAcceptance: coverage(humanAccepted.length, samples.length),
      cost: coverage(costs.length, samples.length),
      latency: coverage(latencies.length, samples.length)
    }
  };
  if (result.status === "insufficient") result.insufficientReason = `样本 ${samples.length} 条，少于门槛 ${minimum} 条`;
  return result;
}

function metricDelta(champion, challenger) {
  return champion === null || challenger === null ? null : challenger - champion;
}

function ratioRegression(champion, challenger) {
  if (champion === null || challenger === null) return null;
  if (champion === 0) return challenger === 0 ? 0 : Infinity;
  return (challenger - champion) / champion;
}

function gate(id, label, type, passed, detail) {
  return { id, label, type, status: passed ? "passed" : "failed", passed, detail };
}

function percent(value) {
  return value === null ? "暂无" : `${(value * 100).toFixed(1)}%`;
}

function percentagePointDelta(value) {
  if (value === null) return "暂无";
  const points = value * 100;
  return `${points > 0 ? "+" : ""}${points.toFixed(1)} 个百分点`;
}

function fixed(value, digits = 2) {
  return value === null ? "暂无" : Number(value).toFixed(digits);
}

function extractCaseIds(samples) {
  const ids = samples.map((sample) => sample.caseId).filter((id) => id !== undefined && id !== null && String(id));
  return ids.length === samples.length ? ids.map(String).sort() : null;
}

function sameCaseSet(championSamples, challengerSamples) {
  if (championSamples.length !== challengerSamples.length) return false;
  const championIds = extractCaseIds(championSamples);
  const challengerIds = extractCaseIds(challengerSamples);
  if (!championIds && !challengerIds) return true;
  if (!championIds || !challengerIds) return false;
  return championIds.every((id, index) => id === challengerIds[index]);
}

function bucketOf(sample) {
  // 评测 scope 可能是项目级/general，不能拿它覆盖每条样本的真实语体。
  // 样本携带 contentType 时以它为准，否则才回落到 scope 标签。
  return String(sample?.contentType || sample?.scope?.contentType || "general");
}

function countValues(items, keyOf) {
  const counts = {};
  for (const item of items) {
    const key = keyOf(item);
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

/** 评测样本的语体是否覆盖候选训练语体；候选没有训练记录时跳过。 */
function evaluateTrainingConsistency(championSamples, challengerSamples, trainingBuckets = null) {
  const samples = [...(Array.isArray(championSamples) ? championSamples : []), ...(Array.isArray(challengerSamples) ? challengerSamples : [])];
  const sampleBuckets = countValues(samples, bucketOf);
  const total = samples.length;
  const sampleMain = Object.entries(sampleBuckets).sort((left, right) => right[1] - left[1])[0]?.[0] || "general";
  const training = Object.entries(trainingBuckets || {})
    .map(([bucket, count]) => [String(bucket), Number(count) || 0])
    .filter(([, count]) => count > 0)
    .sort((left, right) => right[1] - left[1]);
  if (!training.length) {
    return { checked: false, passed: true, sampleBuckets, trainingBuckets: {}, sampleMain, trainingMain: "", detail: "候选未记录训练语体，跳过一致性检查" };
  }
  const trainingTotal = training.reduce((sum, [, count]) => sum + count, 0);
  const [trainingMain, trainingMainCount] = training[0];
  // 训练覆盖的是通用/混合语体时，项目级评测是合理的，不做收窄检查。
  if (["general", "auto", "all", "any", "*"].includes(trainingMain.toLowerCase()) || trainingMainCount / Math.max(1, trainingTotal) < 0.6) {
    return { checked: false, passed: true, sampleBuckets, trainingBuckets: Object.fromEntries(training), sampleMain, trainingMain, detail: "训练覆盖通用或混合语体，按项目级评测" };
  }
  const share = (sampleBuckets[trainingMain] || 0) / Math.max(1, total);
  const passed = sampleMain.toLowerCase() === trainingMain.toLowerCase() && share >= 0.5;
  return {
    checked: true,
    passed,
    sampleBuckets,
    trainingBuckets: Object.fromEntries(training),
    sampleMain,
    trainingMain,
    detail: passed
      ? `样本主桶 ${sampleMain} 与训练主桶 ${trainingMain} 一致（${(share * 100).toFixed(1)}%）`
      : `样本主桶 ${sampleMain || "未知"}，训练主桶 ${trainingMain}；评测样本与候选训练语体不一致，本次评测不能作为晋升依据`
  };
}

function finiteDelta(value) {
  return Number.isFinite(value) ? value : null;
}

export function buildChinesePromotionReport(result) {
  const conclusion = result.status === "promote"
    ? "建议晋升候选版本"
    : result.status === "reject"
      ? "配对统计与硬门禁未通过，拒绝晋升"
      : result.status === "inconsistent"
        ? "评测样本与候选训练语体不一致，本次评测无效"
        : "证据不足或未观察到实质收益，暂不晋升";
  const champion = result.championMetrics;
  const challenger = result.challengerMetrics;
  const stats = result.stats || {};
  const lines = [
    `结论：${conclusion}`,
    `统计判定：${result.verdict || result.status}${result.reasons?.length ? `（${result.reasons.join("；")}）` : ""}`,
    `范围：${result.scope.locale} × ${result.scope.contentType} × ${result.scope.domain} × ${result.scope.project}`,
    `样本：生效版本 ${champion.sampleSize} 条；候选版本 ${challenger.sampleSize} 条；配对 ${stats.cases ?? "—"} 组；最低 ${champion.minimumSampleSize} 条。`,
    `强制术语正确率：${percent(champion.mandatoryTermAccuracy)} → ${percent(challenger.mandatoryTermAccuracy)}`,
    `硬错误：${fixed(champion.hardErrorCount, 0)} → ${fixed(challenger.hardErrorCount, 0)}；无硬错误率 ${percent(champion.hardErrorFreeRate)} → ${percent(challenger.hardErrorFreeRate)}`,
    `QA 平均分：${fixed(champion.qaScore, 1)} → ${fixed(challenger.qaScore, 1)}`,
    `人工编辑距离：${percent(champion.humanEditDistance)} → ${percent(challenger.humanEditDistance)}；接受率 ${percent(champion.humanAcceptanceRate)} → ${percent(challenger.humanAcceptanceRate)}`,
    `平均成本：${fixed(champion.cost.average, 4)} → ${fixed(challenger.cost.average, 4)}；平均延迟 ${fixed(champion.latencyMs.average, 0)}ms → ${fixed(challenger.latencyMs.average, 0)}ms。`
  ];
  if (stats.editDistance) lines.push(`编辑距离配对差（候选−生效）：${fixed(stats.editDistance.observed, 4)}，95% CI [${fixed(stats.editDistance.low, 4)}, ${fixed(stats.editDistance.high, 4)}]`);
  if (stats.qaScore) lines.push(`QA 配对差：${fixed(stats.qaScore.observed, 2)}，95% CI [${fixed(stats.qaScore.low, 2)}, ${fixed(stats.qaScore.high, 2)}]`);
  if (stats.winRate) lines.push(`编辑距离胜率：候选 ${stats.winRate.challengerWins} / 生效 ${stats.winRate.championWins}（平局 ${stats.winRate.ties}；McNemar p=${fixed(stats.winRate.pValue, 4)}）`);
  if (stats.hardErrors) lines.push(`硬错误不一致对：仅生效 ${stats.hardErrors.championOnly} / 仅候选 ${stats.hardErrors.challengerOnly}（McNemar p=${fixed(stats.hardErrors.pValue, 4)}）`);
  if (result.insufficientReasons?.length) lines.push(`证据缺口：${result.insufficientReasons.join("；")}。`);
  if (result.gates?.length) {
    lines.push("门禁：", ...result.gates.map((item) => `${item.passed ? "通过" : "未通过"}｜${item.label}：${item.detail}`));
  }
  return lines.join("\n");
}

/**
 * 比较同一批人工留出样本上的 champion / challenger，并用预注册的配对统计做判定。
 *
 * 与旧版的区别：
 *   - 连续指标比较配对差值的 95% CI，而不是点估计；
 *   - 「不得变差」是非劣性判断（margin 预注册），不是 challenger >= champion；
 *   - 硬错误/术语等确定性 veto 保留，但只有超过噪声容差才阻断；
 *   - 没有实质收益或证据不足时返回 insufficient，而不是被判成 reject；
 *   - 评测样本语体与候选训练语体不一致时返回 inconsistent，本次评测无效。
 */
export function evaluateSkillPromotion({
  scope,
  champion,
  challenger,
  minSamples = DEFAULT_MIN_EVALUATION_SAMPLES,
  minimumCoverage = 0.8,
  guardrails = {},
  requestedCaseCount = null,
  trainingBuckets = null
} = {}) {
  const normalizedScope = normalizeLearningScope(scope);
  if (!isPlainObject(champion) || !Array.isArray(champion.samples)) throw new TypeError("champion.samples 必须是数组");
  if (!isPlainObject(challenger) || !Array.isArray(challenger.samples)) throw new TypeError("challenger.samples 必须是数组");
  assertExactLearningScope(normalizedScope, champion.scope ?? champion.skill?.scope, "生效版本 ");
  assertExactLearningScope(normalizedScope, challenger.scope ?? challenger.skill?.scope, "候选版本 ");
  const minimumSamples = Math.max(1, Math.trunc(finiteNumber(minSamples) ?? DEFAULT_MIN_EVALUATION_SAMPLES));
  const limits = { ...DEFAULT_PAIRED_GUARDRAILS, ...(isPlainObject(guardrails) ? guardrails : {}) };
  // 兼容旧调用方使用的键名：maximumEditDistanceRegression 语义等同 editDistanceMargin。
  if (Number.isFinite(Number(guardrails.maximumEditDistanceRegression))) limits.editDistanceMargin = Math.max(0, Number(guardrails.maximumEditDistanceRegression));
  const requiredCoverage = Math.max(0, Math.min(1, Number(minimumCoverage) || limits.minimumCoverage));
  const requireCost = guardrails.requireCost !== false;
  const championMetrics = calculateSkillEvaluationMetrics(champion.samples, { scope: normalizedScope, minSamples: minimumSamples });
  const challengerMetrics = calculateSkillEvaluationMetrics(challenger.samples, { scope: normalizedScope, minSamples: minimumSamples });

  const cases = groupPairedCases(champion.samples, challenger.samples);
  const repetitions = Math.max(1, Math.trunc(Number(guardrails.bootstrapRepetitions) || DEFAULT_PAIRED_GUARDRAILS.bootstrapRepetitions));
  const statistics = {
    editDistance: clusterBootstrapDelta(cases, (sample) => sample.humanEditDistance, { repetitions }),
    qaScore: clusterBootstrapDelta(cases, (sample) => sample.qaScore, { repetitions }),
    humanAcceptance: clusterBootstrapDelta(cases, (sample) => (typeof sample.humanAccepted === "boolean" ? (sample.humanAccepted ? 1 : 0) : null), { repetitions }),
    cost: clusterBootstrapDelta(cases, (sample) => sample.cost ?? sample.costUsd, { repetitions }),
    latency: clusterBootstrapDelta(cases, (sample) => sample.latencyMs, { repetitions }),
    winRate: pairedWinRate(cases, (sample) => sample.humanEditDistance),
    hardErrors: pairedBinaryTable(cases, (sample) => Number(sample.hardErrorCount) > 0)
  };
  const deltas = {
    mandatoryTermAccuracy: metricDelta(championMetrics.mandatoryTermAccuracy, challengerMetrics.mandatoryTermAccuracy),
    hardErrorCount: metricDelta(championMetrics.hardErrorCount, challengerMetrics.hardErrorCount),
    qaScore: statisticObserved(statistics.qaScore),
    humanEditDistance: statisticObserved(statistics.editDistance),
    humanAcceptanceRate: statisticObserved(statistics.humanAcceptance),
    averageCost: metricDelta(championMetrics.cost.average, challengerMetrics.cost.average),
    averageLatencyMs: metricDelta(championMetrics.latencyMs.average, challengerMetrics.latencyMs.average)
  };
  const insufficientReasons = [];
  const gates = [];
  // 非劣性检验失败不等于"显著变差"：区间横跨持平时应判证据不足（inconclusive），
  // 只有区间整体落在回退一侧才判 reject，避免把噪声当成回退去自动改版。
  const rejectionReasons = [];
  const inconclusiveReasons = [];
  const significantlyWorse = (interval, higherIsBetter) => Boolean(interval)
    && (higherIsBetter ? interval.high < 0 : interval.low > 0);
  const metricCoverage = (key) => Math.min(championMetrics.coverage?.[key] ?? 0, challengerMetrics.coverage?.[key] ?? 0);

  const minimumCases = Math.max(1, Math.trunc(Number(limits.minimumCases) || Math.min(minimumSamples, 10)));
  const minimumCaseCoverage = Math.max(0, Math.min(1, Number(limits.minimumCaseCoverage) || 0.9));
  if (!sameCaseSet(champion.samples, challenger.samples)) insufficientReasons.push("双方未使用同一组评测样本");
  if (cases.length < minimumCases) insufficientReasons.push(`可配对的样本组只有 ${cases.length}，少于 ${minimumCases} 组`);
  if (championMetrics.sampleSize < minimumSamples || challengerMetrics.sampleSize < minimumSamples) insufficientReasons.push(`样本少于门槛 ${minimumSamples} 条`);
  if (Number.isFinite(Number(requestedCaseCount)) && Number(requestedCaseCount) > 0) {
    const ratio = cases.length / Number(requestedCaseCount);
    if (ratio < minimumCaseCoverage) insufficientReasons.push(`评测只完成 ${cases.length}/${Number(requestedCaseCount)} 组（${(ratio * 100).toFixed(1)}%），低于 ${(minimumCaseCoverage * 100).toFixed(1)}%`);
  }
  for (const [key, label] of [["qaScore", "QA 分"], ["humanEditDistance", "人工编辑距离"], ["hardErrors", "硬错误"]]) {
    if (metricCoverage(key) < requiredCoverage) insufficientReasons.push(`${label}数据覆盖率低于 ${percent(requiredCoverage)}`);
  }
  const editMde = minimumDetectableEffect(statistics.editDistance?.standardError);
  const qaMde = minimumDetectableEffect(statistics.qaScore?.standardError);
  gates.push(gate("sample_coverage", "样本量与配对覆盖足以形成结论", "data", insufficientReasons.length === 0,
    insufficientReasons.length
      ? insufficientReasons.join("；")
      : `${cases.length} 组配对、${championMetrics.sampleSize + challengerMetrics.sampleSize} 条样本；可检测编辑距离差约 ${percent(editMde)}、QA 差约 ${fixed(qaMde, 2)} 分`));

  const consistency = evaluateTrainingConsistency(champion.samples, challenger.samples, trainingBuckets);
  gates.push(gate("scope_consistency", "评测语体与候选训练语体一致", "data", consistency.passed, consistency.detail));

  const termApplicable = championMetrics.requiredTermTotal > 0 || challengerMetrics.requiredTermTotal > 0;
  const termPassed = !termApplicable || (
    championMetrics.mandatoryTermAccuracy !== null
    && challengerMetrics.mandatoryTermAccuracy !== null
    && challengerMetrics.mandatoryTermAccuracy >= championMetrics.mandatoryTermAccuracy - Number(limits.mandatoryTermMargin)
  );
  gates.push(gate("mandatory_terms", "强制术语不得回退", "hard", termPassed,
    termApplicable ? `${percent(championMetrics.mandatoryTermAccuracy)} → ${percent(challengerMetrics.mandatoryTermAccuracy)}；容差 ${(limits.mandatoryTermMargin * 100).toFixed(1)} 个百分点` : "本评测集无强制术语，按不适用处理"));
  if (!termPassed) rejectionReasons.push({ label: "强制术语不得回退" });

  const hardIncrease = (challengerMetrics.hardErrorCount ?? 0) - (championMetrics.hardErrorCount ?? 0);
  const hardSignificant = statistics.hardErrors.discordant >= 2
    && statistics.hardErrors.pValue < limits.significance
    && statistics.hardErrors.challengerOnly > statistics.hardErrors.championOnly;
  const hardPassed = hardIncrease <= Number(limits.hardErrorTolerance) && !hardSignificant;
  gates.push(gate("hard_errors", "硬错误不得显著增加", "hard", hardPassed,
    `${championMetrics.hardErrorCount} → ${challengerMetrics.hardErrorCount}（容差 +${limits.hardErrorTolerance}；McNemar p=${fixed(statistics.hardErrors.pValue, 4)}）`));
  if (!hardPassed) (hardSignificant ? rejectionReasons : inconclusiveReasons).push({ label: "硬错误不得显著增加" });

  const qaGuard = nonInferiority(statistics.qaScore, { margin: Number(limits.qaScoreMargin), higherIsBetter: true });
  gates.push(gate("qa_score", "QA 分不劣于生效版本", "quality", qaGuard.passed, qaGuard.detail));
  if (!qaGuard.passed) (significantlyWorse(statistics.qaScore, true) ? rejectionReasons : inconclusiveReasons).push({ label: "QA 分不劣于生效版本" });

  const editGuard = nonInferiority(statistics.editDistance, { margin: Number(limits.editDistanceMargin), higherIsBetter: false });
  gates.push(gate("human_edit", "人工编辑距离回退在允许范围内", "quality", editGuard.passed, editGuard.detail));
  if (!editGuard.passed) (significantlyWorse(statistics.editDistance, false) ? rejectionReasons : inconclusiveReasons).push({ label: "人工编辑距离回退在允许范围内" });

  const acceptanceCoverage = metricCoverage("humanAcceptance");
  const acceptanceGuard = acceptanceCoverage < requiredCoverage
    ? { passed: true, detail: `人工接受率覆盖率 ${percent(acceptanceCoverage)} 低于 ${percent(requiredCoverage)}，本项跳过` }
    : nonInferiority(statistics.humanAcceptance, { margin: Number(limits.acceptanceMargin), higherIsBetter: true });
  gates.push(gate("human_acceptance", "人工接受率不劣于生效版本", "quality", acceptanceGuard.passed, acceptanceGuard.detail));
  if (!acceptanceGuard.passed) (significantlyWorse(statistics.humanAcceptance, true) ? rejectionReasons : inconclusiveReasons).push({ label: "人工接受率不劣于生效版本" });

  if (requireCost) {
    const costRegression = ratioRegression(championMetrics.cost.average, challengerMetrics.cost.average);
    const costPassed = costRegression !== null ? costRegression <= Number(limits.maximumCostRegression) : true;
    gates.push(gate("cost", "成本回退在允许范围内", "efficiency", costPassed,
      costRegression === null ? "成本数据缺失，本项跳过" : `变化 ${costRegression === Infinity ? "无限" : percent(costRegression)}，上限 ${percent(limits.maximumCostRegression)}`));
    if (!costPassed) rejectionReasons.push({ label: "成本回退在允许范围内" });
  }
  const latencyRegression = ratioRegression(championMetrics.latencyMs.average, challengerMetrics.latencyMs.average);
  const latencyPassed = latencyRegression !== null ? latencyRegression <= Number(limits.maximumLatencyRegression) : true;
  gates.push(gate("latency", "延迟回退在允许范围内", "efficiency", latencyPassed,
    latencyRegression === null ? "延迟数据缺失，本项跳过" : `变化 ${percent(latencyRegression)}，上限 ${percent(limits.maximumLatencyRegression)}`));
  if (!latencyPassed) rejectionReasons.push({ label: "延迟回退在允许范围内" });

  const materialGains = {
    // 编辑距离胜率显著为正：不看均值被少数极端样本拉动。
    winRate: statistics.winRate.winRate !== null
      && statistics.winRate.winRate >= Number(limits.minimumWinRate)
      && statistics.winRate.pValue < limits.significance,
    editDistance: statistics.editDistance !== null && statistics.editDistance.high < -Number(limits.minimumEditDistanceGain),
    qaScore: statistics.qaScore !== null && statistics.qaScore.low > Number(limits.minimumQaGain),
    humanAcceptance: statistics.humanAcceptance !== null && statistics.humanAcceptance.low > Number(limits.minimumAcceptanceGain),
    // 成本/延迟只作守卫：省 token 不是翻译质量收益，不能单独成为晋升理由。
    cost: false,
    latency: false
  };
  const allowedGainKeys = Array.isArray(guardrails.materialGainMetrics) && guardrails.materialGainMetrics.length
    ? guardrails.materialGainMetrics.filter((key) => Object.hasOwn(materialGains, key))
    : Object.keys(materialGains);
  const achieved = allowedGainKeys.filter((key) => materialGains[key]);
  const materialImprovement = achieved.length > 0;
  const restricted = allowedGainKeys.length < Object.keys(materialGains).length;
  gates.push(gate("material_gain", "至少有一项实质收益", "promotion", materialImprovement,
    materialImprovement
      ? `配对证据达到最小改进幅度（${achieved.join("、")}）`
      : `配对区间仍包含持平，尚无晋升价值${restricted ? `（本次只认可 ${allowedGainKeys.join("、")}）` : ""}`));

  let status = "insufficient";
  if (!gates.find((item) => item.id === "sample_coverage").passed) status = "insufficient";
  else if (!gates.find((item) => item.id === "scope_consistency").passed) status = "inconsistent";
  else if (rejectionReasons.length) status = "reject";
  else if (inconclusiveReasons.length) status = "inconclusive";
  else if (gates.find((item) => item.id === "material_gain").passed) status = "promote";
  else status = "inconclusive";
  const verdict = status === "inconsistent" ? "inconsistent" : status === "promote" ? "promote" : status === "reject" ? "reject" : "inconclusive";
  const reasons = status === "promote"
    ? achieved
    : status === "reject"
      ? rejectionReasons.map((item) => `未满足「${item.label}」`)
      : status === "inconsistent"
        ? ["评测样本与训练语体不一致"]
        : status === "inconclusive"
          ? (inconclusiveReasons.length
            ? inconclusiveReasons.map((item) => `无法排除回退「${item.label}」`)
            : ["没有显著收益，也无法排除噪声"])
          : insufficientReasons.length ? insufficientReasons.slice(0, 3) : ["没有显著收益，也无法排除噪声"];
  const result = {
    schemaVersion: LEARNING_ENGINE_SCHEMA_VERSION,
    scope: cloneJson(normalizedScope),
    scopeKey: learningScopeKey(normalizedScope),
    championId: String(champion.id ?? champion.skill?.id ?? "champion"),
    challengerId: String(challenger.id ?? challenger.skill?.id ?? "challenger"),
    championMetrics,
    challengerMetrics,
    deltas,
    stats: { ...statistics, cases: cases.length, repetitions, editMde, qaMde },
    gates,
    appliedGuardrails: { ...limits, requireCost, minimumSamples, requiredCoverage },
    insufficientReasons,
    materialGains,
    verdict,
    reasons,
    status,
    promotable: status === "promote",
    reportZh: ""
  };
  result.reportZh = buildChinesePromotionReport(result);
  return result;
}

function statisticObserved(interval) {
  return interval ? interval.observed : null;
}
function trajectoryStage(value = {}) {
  return {
    qaScore: numericField(value, ["qaScore"], { minimum: 0, maximum: 100 }),
    hardErrorCount: hardErrorCount(value),
    terms: termCounts(value)
  };
}

function attribution(factor, label, direction, confidence, evidence) {
  return { factor, label, direction, confidence, evidence: evidence.filter(Boolean) };
}

/**
 * Produce a cautious, human-readable attribution summary from one completed
 * trajectory. It reports evidence signals, not unverifiable causal certainty.
 */
export function summarizeTrajectoryAttribution(trajectory = {}) {
  if (!isPlainObject(trajectory)) throw new TypeError("轨迹必须是对象");
  const scope = normalizeLearningScope(trajectory.scope);
  const initial = trajectoryStage(trajectory.initial || {});
  const final = trajectoryStage(trajectory.final || {});
  const context = isPlainObject(trajectory.context) ? trajectory.context : {};
  const humanFeedback = isPlainObject(trajectory.humanFeedback) ? trajectory.humanFeedback : {};
  const revisions = Array.isArray(trajectory.revisions) ? trajectory.revisions : [];
  const contributions = [];

  const qaDelta = initial.qaScore === null || final.qaScore === null ? null : final.qaScore - initial.qaScore;
  const hardErrorDelta = initial.hardErrorCount === null || final.hardErrorCount === null ? null : final.hardErrorCount - initial.hardErrorCount;
  const initialTermAccuracy = initial.terms?.total ? initial.terms.hits / initial.terms.total : null;
  const finalTermAccuracy = final.terms?.total ? final.terms.hits / final.terms.total : null;
  const termDelta = initialTermAccuracy === null || finalTermAccuracy === null ? null : finalTermAccuracy - initialTermAccuracy;

  if (termDelta !== null && termDelta !== 0) {
    contributions.push(attribution("terminology", "术语约束", termDelta > 0 ? "positive" : "negative", 0.9,
      [`强制术语正确率 ${percent(initialTermAccuracy)} → ${percent(finalTermAccuracy)}`]));
  } else if (Array.isArray(context.requiredTerms) && context.requiredTerms.length) {
    contributions.push(attribution("terminology", "术语约束", "exposed", 0.35,
      [`翻译上下文加载 ${context.requiredTerms.length} 条强制术语；仅能确认使用过，不能单独证明因果`]));
  }
  if ((qaDelta !== null && qaDelta !== 0) || (hardErrorDelta !== null && hardErrorDelta !== 0) || revisions.length) {
    const positive = (qaDelta ?? 0) > 0 || (hardErrorDelta ?? 0) < 0;
    contributions.push(attribution("qa_revision", "AIQA 修订", positive ? "positive" : "negative", revisions.length ? 0.85 : 0.7, [
      qaDelta === null ? "" : `QA 分 ${fixed(initial.qaScore, 1)} → ${fixed(final.qaScore, 1)}`,
      hardErrorDelta === null ? "" : `硬错误 ${initial.hardErrorCount} → ${final.hardErrorCount}`,
      revisions.length ? `执行 ${revisions.length} 次修订` : ""
    ]));
  }
  if (context.styleProfile?.id) {
    contributions.push(attribution("style_profile", "风格规范", "exposed", 0.35,
      [`加载风格规范 ${context.styleProfile.name || context.styleProfile.id} v${context.styleProfile.version || 1}；需通过对照评测确认贡献`]));
  }
  const memoryCount = Array.isArray(context.translationReferences) ? context.translationReferences.length : 0;
  if (memoryCount) {
    contributions.push(attribution("translation_memory", "相似译例", "exposed", 0.3,
      [`加载 ${memoryCount} 条相似译例；需通过消融评测确认贡献`]));
  }

  const accepted = typeof humanFeedback.accepted === "boolean" ? humanFeedback.accepted : null;
  const humanEdit = editDistanceFromSample({
    humanEditDistance: humanFeedback.editDistance,
    translation: trajectory.final?.translation,
    humanFinalTranslation: humanFeedback.finalTranslation
  });
  if (accepted !== null || humanEdit !== null) {
    contributions.push(attribution("human_feedback", "人工反馈", accepted === false || (humanEdit ?? 0) > 0.1 ? "correction" : "positive", 1,
      [accepted === null ? "" : `人工${accepted ? "接受" : "拒绝"}`, humanEdit === null ? "" : `编辑距离 ${percent(humanEdit)}`]));
  }

  const learningCandidates = [];
  if (final.terms?.total && final.terms.hits < final.terms.total) {
    learningCandidates.push({ type: "terminology_rule", priority: "high", reason: `最终仍漏用 ${final.terms.total - final.terms.hits} 条强制术语` });
  }
  if ((final.hardErrorCount ?? 0) > 0) {
    learningCandidates.push({ type: "qa_rule", priority: "high", reason: `最终仍有 ${final.hardErrorCount} 个硬错误` });
  }
  if (accepted === false || (humanEdit ?? 0) > 0.1) {
    learningCandidates.push({ type: "style_or_prompt_patch", priority: "medium", reason: "人工拒绝或编辑幅度较大，应提炼修订模式并进入候选技能评测" });
  }
  if (accepted === true && (humanEdit === null || humanEdit <= 0.03) && (final.hardErrorCount ?? 0) === 0) {
    learningCandidates.push({ type: "positive_example", priority: "low", reason: "人工低编辑接受，可作为同作用域正向译例" });
  }

  const positiveSignals = contributions.filter((item) => item.direction === "positive").length;
  const negativeSignals = contributions.filter((item) => ["negative", "correction"].includes(item.direction)).length;
  const outcome = negativeSignals ? "needs_learning" : positiveSignals || accepted === true ? "improved" : "observed";
  const reportLines = [
    `轨迹：${trajectory.id || "未命名"}`,
    `范围：${scope.locale} × ${scope.contentType} × ${scope.domain} × ${scope.project}`,
    `结果：${outcome === "improved" ? "已有正向改进信号" : outcome === "needs_learning" ? "发现需要学习的修订信号" : "仅完成观察，尚不能确认改进"}`,
    ...contributions.map((item) => `${item.label}｜${item.evidence.join("；")}`)
  ];
  if (learningCandidates.length) reportLines.push(`学习候选：${learningCandidates.map((item) => `${item.type}（${item.reason}）`).join("；")}`);

  return {
    schemaVersion: LEARNING_ENGINE_SCHEMA_VERSION,
    trajectoryId: String(trajectory.id || ""),
    scope: cloneJson(scope),
    scopeKey: learningScopeKey(scope),
    outcome,
    deltas: { qaScore: qaDelta, hardErrorCount: hardErrorDelta, mandatoryTermAccuracy: termDelta, humanEditDistance: humanEdit },
    contributions,
    learningCandidates,
    reportZh: reportLines.join("\n")
  };
}
