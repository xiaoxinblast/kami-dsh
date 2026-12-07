/**
 * 配对评测统计工具。
 *
 * 学习闭环的晋升判定不再比较两个点估计，而是把同一批人工终稿上的
 * champion / challenger 输出当作配对实验样本：
 *   - 连续指标：按 case 聚类的配对 bootstrap 置信区间；
 *   - 二元指标：McNemar 精确检验；
 *   - 「不得变差」：预注册 margin 的非劣性判断；
 *   - 样本量：由配对差的标准误估算最小可检测效应。
 *
 * 纯函数、确定性 RNG，不依赖模型或存储，便于单元测试与离线复算。
 * 注意：margin 与 policy 版本一起固定，修改 margin 视为新评测口径。
 */

export const STATS_POLICY_VERSION = "kami-paired-stats-v1";

const Z_975 = 1.959963984540054;
const Z_POWER_80 = 0.8416212335729143;

/** 固定种子的 mulberry32，保证同一输入的重采样结果可复现。 */
export function createRandom(seed = 20261207) {
  let state = Number(seed) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function round(value, digits = 6) {
  return value === null || value === undefined || Number.isNaN(value) ? null : Number(Number(value).toFixed(digits));
}

/** 稳定分组键：同一 case 的多轮重复共享 cluster；评测样本的 caseId 形如 `<id>#r2`。 */
export function caseGroupKey(sample) {
  const source = String(sample?.sourceCaseId || sample?.caseId || "").replace(/#r\d+$/u, "");
  return source || String(sample?.caseId || "");
}

/**
 * 把两个变体的扁平样本按 case 配成簇。
 * 只保留双方都有样本的 case；各自保留全部重复 draw（它们不是独立样本）。
 */
export function groupPairedCases(championSamples = [], challengerSamples = []) {
  const group = (samples) => {
    const map = new Map();
    for (const sample of Array.isArray(samples) ? samples : []) {
      const key = caseGroupKey(sample);
      if (!key) continue;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(sample);
    }
    return map;
  };
  const champion = group(championSamples), challenger = group(challengerSamples);
  const cases = [];
  for (const [key, samples] of champion) {
    const other = challenger.get(key);
    if (other?.length) cases.push({ key, champion: samples, challenger: other });
  }
  return cases;
}

function caseValue(caseEntry, side, selector) {
  const values = caseEntry[side]
    .map((sample) => Number(selector(sample)))
    .filter((value) => Number.isFinite(value));
  return mean(values);
}

/**
 * 按 case 聚类的配对 bootstrap：对 case 有放回重采样，再对选中 case 的
 * 「候选 − 生效」差值求均值。同一 case 的多轮重复先取均值，避免把重复采样
 * 当成独立证据、虚增样本量。
 */
export function clusterBootstrapDelta(cases, selector, { repetitions = 10_000, seed = 20261207, confidence = 0.95 } = {}) {
  const deltas = [];
  for (const caseEntry of Array.isArray(cases) ? cases : []) {
    const champion = caseValue(caseEntry, "champion", selector);
    const challenger = caseValue(caseEntry, "challenger", selector);
    if (champion === null || challenger === null) continue;
    deltas.push(challenger - champion);
  }
  if (!deltas.length) return null;
  const observed = mean(deltas);
  const random = createRandom(seed);
  const samples = [];
  const runs = Math.max(100, Math.trunc(Number(repetitions) || 10_000));
  for (let run = 0; run < runs; run += 1) {
    let total = 0;
    for (let index = 0; index < deltas.length; index += 1) total += deltas[Math.floor(random() * deltas.length)];
    samples.push(total / deltas.length);
  }
  samples.sort((left, right) => left - right);
  const lowerPercentile = Math.min(0.5, Math.max(0, (1 - confidence) / 2));
  const low = samples[Math.floor(runs * lowerPercentile)];
  const high = samples[Math.min(runs - 1, Math.floor(runs * (1 - lowerPercentile)))];
  const sampleMean = mean(samples);
  const variance = samples.reduce((sum, value) => sum + (value - sampleMean) ** 2, 0) / Math.max(1, runs - 1);
  return {
    observed: round(observed),
    low: round(low),
    high: round(high),
    standardError: round(Math.sqrt(variance)),
    cases: deltas.length,
    draws: cases.reduce((sum, caseEntry) => sum + Math.min(caseEntry.champion.length, caseEntry.challenger.length), 0),
    confidence,
    repetitions: runs
  };
}

/** 精确二项检验的双侧 p 值；用于 McNemar 与胜率显著性。 */
export function binomialExactTwoSided(successes, trials) {
  const n = Math.max(0, Math.trunc(Number(trials) || 0));
  const k = Math.max(0, Math.min(n, Math.trunc(Number(successes) || 0)));
  if (!n) return 1;
  const logChoose = (total, chosen) => {
    let value = 0;
    for (let index = 1; index <= chosen; index += 1) value += Math.log(total - index + 1) - Math.log(index);
    return value;
  };
  const probabilityAt = (value) => Math.exp(logChoose(n, value) + value * Math.log(0.5) + (n - value) * Math.log(0.5));
  const tail = Math.min(k, n - k);
  let probability = 0;
  for (let value = 0; value <= tail; value += 1) probability += probabilityAt(value);
  return Math.min(1, 2 * probability);
}

/** 配对二元指标的 2×2 表 + McNemar 精确检验（只利用不一致对）。 */
export function pairedBinaryTable(cases, predicate) {
  const table = { both: 0, championOnly: 0, challengerOnly: 0, neither: 0 };
  for (const caseEntry of Array.isArray(cases) ? cases : []) {
    const pairs = Math.min(caseEntry.champion.length, caseEntry.challenger.length);
    for (let index = 0; index < pairs; index += 1) {
      const champion = Boolean(predicate(caseEntry.champion[index]));
      const challenger = Boolean(predicate(caseEntry.challenger[index]));
      if (champion && challenger) table.both += 1;
      else if (champion) table.championOnly += 1;
      else if (challenger) table.challengerOnly += 1;
      else table.neither += 1;
    }
  }
  table.discordant = table.championOnly + table.challengerOnly;
  table.pValue = round(binomialExactTwoSided(Math.min(table.championOnly, table.challengerOnly), table.discordant), 6);
  return table;
}

/**
 * 每个 case 上「候选更好」的胜率。
 * lowerIsBetter=true（编辑距离）时候选值更小算胜。
 */
export function pairedWinRate(cases, selector, { lowerIsBetter = true } = {}) {
  let challengerWins = 0, championWins = 0, ties = 0;
  for (const caseEntry of Array.isArray(cases) ? cases : []) {
    const champion = caseValue(caseEntry, "champion", selector);
    const challenger = caseValue(caseEntry, "challenger", selector);
    if (champion === null || challenger === null) continue;
    const challengerBetter = lowerIsBetter ? challenger < champion : challenger > champion;
    const championBetter = lowerIsBetter ? challenger > champion : challenger < champion;
    if (challengerBetter && !championBetter) challengerWins += 1;
    else if (championBetter && !challengerBetter) championWins += 1;
    else ties += 1;
  }
  const decided = challengerWins + championWins;
  return {
    challengerWins,
    championWins,
    ties,
    winRate: decided ? round(challengerWins / decided) : null,
    pValue: round(binomialExactTwoSided(Math.min(challengerWins, championWins), decided), 6),
    cases: challengerWins + championWins + ties
  };
}

/**
 * 非劣性判断：challenger 相对 champion 的差值是否落在预注册 margin 内。
 *
 * - higherIsBetter=true（QA 分）：要求差值 95% CI 的下界 ≥ -margin；
 * - higherIsBetter=false（编辑距离）：要求差值 95% CI 的上界 ≤ margin。
 *
 * 只看区间，不看点估计，避免把噪声当成回退。
 */
export function nonInferiority(interval, { margin = 0, higherIsBetter = true } = {}) {
  if (!interval) return { passed: false, detail: "缺少配对区间" };
  const limit = Math.max(0, Number(margin) || 0);
  const passed = higherIsBetter ? interval.low >= -limit : interval.high <= limit;
  const direction = higherIsBetter ? "下界 ≥ −" : "上界 ≤ ";
  const bound = higherIsBetter ? interval.low : interval.high;
  return {
    passed,
    margin: limit,
    detail: `95% CI [${format(interval.low)}, ${format(interval.high)}]，要求${direction}${format(limit)}（实际 ${format(bound)}）`
  };
}

function format(value) {
  return value === null || value === undefined ? "—" : Number(value).toFixed(3);
}

/**
 * 最小可检测效应（配对 t 检验近似）：
 * MDE ≈ (z_{1−α/2} + z_{power}) × standardError。
 * 用来在样本不足时告诉用户「还需要多少条样本才能看清多大的差异」。
 */
export function minimumDetectableEffect(standardError, { alpha = 0.05, power = 0.8 } = {}) {
  if (standardError === null || standardError === undefined) return null;
  const error = Number(standardError);
  if (!Number.isFinite(error) || error < 0) return null;
  const alphaZ = alpha === 0.05 ? Z_975 : 1.959963984540054;
  const powerZ = power === 0.8 ? Z_POWER_80 : 0.8416212335729143;
  return round((alphaZ + powerZ) * error);
}

/** 判定结果分类：供报告与自动链路区分「真回退 / 无法下结论」。 */
export const VERDICTS = Object.freeze(["promote", "reject", "inconclusive", "inconsistent"]);
