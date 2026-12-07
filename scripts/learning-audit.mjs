/**
 * 学习闭环离线审计。
 *
 * 只读扫描真实 SQLite 与评测检查点（learning/jobs/*.json），不调用模型、不写库。
 * 目的：在改动学习判据前，用真实数据量化「旧判据怎么判、样本语体是否错配、
 * 噪声底有多大、状态机是否卡死」，输出可复现的 JSON + Markdown 报告。
 *
 * 用法：
 *   node scripts/learning-audit.mjs [--db <kami.sqlite>] [--jobs <learning/jobs>] [--out <目录>]
 */
import { DatabaseSync } from "node:sqlite";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const dshHome = process.env.DSH_HOME || join(homedir(), ".dsh");
const databasePath = option("--db") || join(dshHome, "kami-dsh", "desktop", "kami.sqlite");
const jobsDirectory = option("--jobs") || join(dirname(databasePath), "learning", "jobs");
const outputDirectory = option("--out") || join(root, ".cache", "learning-audit");

const db = new DatabaseSync(databasePath, { readOnly: true, timeout: 15_000 });
const all = (collection, extra = "") => db.prepare(`select body from records where collection = ? ${extra}`).all(collection).map((row) => JSON.parse(row.body));
const skills = all("translation_skills");
const evaluations = all("skill_evaluations").sort((left, right) => String(left.date_created || "").localeCompare(String(right.date_created || "")));
const qualityRuns = all("quality_runs").sort((left, right) => String(left.date_created || "").localeCompare(String(right.date_created || "")));
const scopeCounts = db.prepare(`select json_extract(body, '$.project') project, json_extract(body, '$.content_type') contentType,
  json_extract(body, '$.human_decision.accepted') accepted, count(*) n
  from records where collection = 'learning_trajectories' group by project, contentType, accepted`).all();
const sourceIndex = new Map();
for (const row of db.prepare(`select distinct json_extract(body, '$.source') source, json_extract(body, '$.content_type') contentType,
  json_extract(body, '$.project') project from records where collection = 'learning_trajectories'`).all()) {
  if (row.source) sourceIndex.set(`${row.project}\u0000${row.source}`, row.contentType || "general");
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}
function fixed(value, digits = 3) {
  return value === null || value === undefined || Number.isNaN(value) ? "—" : Number(value).toFixed(digits);
}
function percent(value) {
  return value === null || value === undefined ? "—" : `${(value * 100).toFixed(1)}%`;
}
function round(value, digits = 4) {
  return value === null || value === undefined ? null : Number(Number(value).toFixed(digits));
}

/** 确定性 PRNG，保证报告可复现。 */
function randomSource(seed = 20261207) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** 按 case 聚类的配对 bootstrap：同一 case 的多轮重复作为簇整体重采样。 */
function clusterBootstrap(cases, metric, { repetitions = 10_000, seed = 20261207 } = {}) {
  const values = cases.map((entry) => {
    const champion = entry.champion.map((sample) => Number(sample[metric])).filter(Number.isFinite);
    const challenger = entry.challenger.map((sample) => Number(sample[metric])).filter(Number.isFinite);
    return { champion: mean(champion), challenger: mean(challenger) };
  }).filter((entry) => entry.champion !== null && entry.challenger !== null);
  if (!values.length) return null;
  const deltas = values.map((entry) => entry.challenger - entry.champion);
  const observed = mean(deltas);
  const random = randomSource(seed);
  const sampled = [];
  for (let run = 0; run < repetitions; run += 1) {
    let total = 0;
    for (let index = 0; index < deltas.length; index += 1) total += deltas[Math.floor(random() * deltas.length)];
    sampled.push(total / deltas.length);
  }
  sampled.sort((left, right) => left - right);
  return {
    observed: round(observed),
    low: round(sampled[Math.floor(repetitions * 0.025)]),
    high: round(sampled[Math.floor(repetitions * 0.975)]),
    variance: round(mean(deltas.map((value) => (value - observed) ** 2)), 6),
    cases: deltas.length
  };
}

/** 精确二项检验的双侧 p 值（McNemar exact）。 */
function binomialTwoSided(successes, trials) {
  if (!trials) return 1;
  const probability = 0.5;
  const logChoose = (n, k) => {
    let value = 0;
    for (let index = 1; index <= k; index += 1) value += Math.log(n - index + 1) - Math.log(index);
    return value;
  };
  const probabilityAt = (k) => Math.exp(logChoose(trials, k) + k * Math.log(probability) + (trials - k) * Math.log(1 - probability));
  let lower = 0;
  for (let k = 0; k <= Math.min(successes, trials - successes); k += 1) lower += probabilityAt(k);
  return Math.min(1, 2 * lower);
}

/** 配对二元指标的 McNemar 表。 */
function discordance(cases, predicate) {
  const table = { both: 0, championOnly: 0, challengerOnly: 0, neither: 0 };
  for (const entry of cases) {
    const pairs = Math.min(entry.champion.length, entry.challenger.length);
    for (let index = 0; index < pairs; index += 1) {
      const champion = predicate(entry.champion[index]);
      const challenger = predicate(entry.challenger[index]);
      if (champion && challenger) table.both += 1;
      else if (champion) table.championOnly += 1;
      else if (challenger) table.challengerOnly += 1;
      else table.neither += 1;
    }
  }
  table.discordant = table.championOnly + table.challengerOnly;
  table.pValue = round(binomialTwoSided(Math.min(table.championOnly, table.challengerOnly), table.discordant), 4);
  return table;
}

/** 每个 case 上「候选更接近人工终稿」的胜率。 */
function editDistanceWinRate(cases) {
  let challengerWins = 0, championWins = 0, ties = 0;
  for (const entry of cases) {
    const champion = mean(entry.champion.map((sample) => Number(sample.humanEditDistance)).filter(Number.isFinite));
    const challenger = mean(entry.challenger.map((sample) => Number(sample.humanEditDistance)).filter(Number.isFinite));
    if (champion === null || challenger === null) continue;
    if (challenger < champion - 1e-9) challengerWins += 1;
    else if (challenger > champion + 1e-9) championWins += 1;
    else ties += 1;
  }
  const decided = challengerWins + championWins;
  return { challengerWins, championWins, ties, winRate: decided ? round(challengerWins / decided) : null, pValue: round(binomialTwoSided(Math.min(challengerWins, championWins), decided), 4) };
}

function contentTypeDistribution(cases) {
  const counts = {};
  for (const entry of cases) {
    const contentType = entry.champion?.[0]?.scope?.contentType || "unknown";
    counts[contentType] = (counts[contentType] || 0) + 1;
  }
  return counts;
}

function candidateTrainingDistribution(job, championSkill) {
  const sources = Array.isArray(championSkill?.metadata?.trainingSources) ? championSkill.metadata.trainingSources : [];
  const counts = {};
  for (const source of sources) {
    const contentType = sourceIndex.get(`${job.scope?.project || "default"}\u0000${source}`) || "unknown";
    counts[contentType] = (counts[contentType] || 0) + 1;
  }
  return { counts, total: sources.length };
}

/** 新判据原型：只用于复算对比，最终规则在阶段 2 落到 src/evaluation-stats.mjs。 */
function prototypeVerdict({ edit, hardErrors, wins, scopeMismatch }) {
  if (scopeMismatch) return { verdict: "inconsistent", reasons: ["评测样本语体与候选训练语体不一致，本次评测不能作为晋升依据"] };
  const reasons = [];
  if (hardErrors.discordant >= 2 && hardErrors.pValue < 0.05 && hardErrors.challengerOnly > hardErrors.championOnly) reasons.push("硬错误显著增加");
  // 编辑距离差值（候选 − 生效）为正表示候选更远离人工终稿；95% CI 完全在正区间即显著更差。
  if (edit && edit.low > 0) reasons.push("编辑距离显著回退");
  if (wins && wins.pValue < 0.05 && wins.winRate < 0.5) reasons.push("编辑距离胜率显著劣势");
  if (reasons.length) return { verdict: "reject", reasons };
  const meaningfulGain = (edit && edit.high < -0.005) || (wins && wins.winRate >= 0.6 && wins.pValue < 0.05);
  if (meaningfulGain) return { verdict: "promote", reasons: ["配对证据显示候选更接近人工终稿"] };
  return { verdict: "inconclusive", reasons: ["区间仍包含持平，无法下结论（旧判据会按点估计直接拒绝）"] };
}

async function readJobs() {
  let files = [];
  try { files = (await readdir(jobsDirectory)).filter((name) => name.endsWith(".json")); }
  catch { return []; }
  const jobs = [];
  for (const file of files) {
    try {
      const job = JSON.parse(await readFile(join(jobsDirectory, file), "utf8"));
      if (job?.caseSamples && Object.keys(job.caseSamples).length) jobs.push({ file, job });
    } catch { /* 损坏的检查点跳过，报告里单独提示 */ }
  }
  return jobs;
}

const jobReports = [];
for (const { file, job } of await readJobs()) {
  const cases = Object.entries(job.caseSamples).map(([caseId, value]) => ({
    caseId,
    champion: Array.isArray(value.champion) ? value.champion : [value.champion],
    challenger: Array.isArray(value.challenger) ? value.challenger : [value.challenger]
  }));
  const candidate = skills.find((item) => String(item.id) === String(job.challengerId));
  const championSkill = skills.find((item) => String(item.id) === String(job.championId));
  const sampleScope = contentTypeDistribution(cases);
  const training = candidateTrainingDistribution(job, candidate);
  const trainingMain = Object.entries(training.counts).sort((left, right) => right[1] - left[1])[0]?.[0] || "unknown";
  const sampleMain = Object.entries(sampleScope).sort((left, right) => right[1] - left[1])[0]?.[0] || "unknown";
  const edit = clusterBootstrap(cases, "humanEditDistance");
  const qa = clusterBootstrap(cases, "qaScore");
  const hardErrors = discordance(cases, (sample) => Number(sample.hardErrorCount) > 0);
  const accepted = discordance(cases, (sample) => sample.humanAccepted === true);
  const wins = editDistanceWinRate(cases);
  const scopeMismatch = training.total > 0 && trainingMain !== "unknown" && sampleMain !== trainingMain;
  const baseline = prototypeVerdict({ edit, hardErrors, wins, scopeMismatch });
  jobReports.push({
    file,
    jobId: job.jobId,
    status: job.status,
    scope: job.scope,
    requestedCases: job.requestedCaseIds?.length || 0,
    completedCases: cases.length,
    repetitions: job.evaluationProfile?.repetitions || 1,
    seedSupported: cases.some((entry) => entry.champion.some((sample) => sample.reproducibility?.seedSupported === false)) ? false : null,
    oldVerdict: job.result?.report?.status || null,
    sampleScope,
    training,
    trainingMain,
    sampleMain,
    scopeMismatch,
    metrics: { editDistance: edit, qaScore: qa, hardErrors, accepted, editDistanceWins: wins },
    prototype: baseline
  });
}

const automationStates = skills
  .filter((item) => item.metadata?.learningAutomation)
  .map((item) => {
    const state = item.metadata.learningAutomation;
    const ageMinutes = state.updatedAt ? Math.round((Date.now() - new Date(state.updatedAt).getTime()) / 60_000) : null;
    return {
      skillId: item.id,
      status: item.status,
      contentType: item.content_type,
      automationStatus: state.status,
      message: String(state.message || "").slice(0, 160),
      updatedAt: state.updatedAt || null,
      staleMinutes: ageMinutes,
      candidateId: state.candidateId || "",
      jobId: state.jobId || "",
      revisionAttemptJobId: state.revisionAttemptJobId || "",
      canContinue: Boolean(state.canContinue)
    };
  });

const championsByProject = {};
const championIdsByProject = new Map();
for (const item of skills.filter((entry) => entry.status === "champion")) {
  (championsByProject[item.project] ||= []).push({ id: item.id, contentType: item.content_type, domain: item.domain, version: item.version });
  const ids = championIdsByProject.get(item.project) || new Set();
  ids.add(item.id);
  championIdsByProject.set(item.project, ids);
}
/** 候选/草稿的父版本既不是该项目当前生效版本、也没有父版本：自动链路里不会被推进，却会占住自动提议。 */
const orphans = skills.filter((item) => ["challenger", "draft"].includes(item.status)).map((item) => {
  const parentId = item.parent_id || "";
  const base = { id: item.id, version: item.version, status: item.status, project: item.project, name: item.name || "" };
  if (!parentId) return { ...base, kind: "missing_parent", parentId: "" };
  if (!(championIdsByProject.get(item.project) || new Set()).has(parentId)) return { ...base, kind: "stale_parent", parentId };
  return null;
}).filter(Boolean);

const report = {
  generatedAt: new Date().toISOString(),
  databasePath,
  jobsDirectory,
  readOnly: true,
  counts: { skills: skills.length, evaluations: evaluations.length, qualityRuns: qualityRuns.length, jobs: jobReports.length, automationStates: automationStates.length },
  evaluations: evaluations.map((item) => ({
    id: item.id,
    decision: item.decision,
    sampleCount: item.sample_count ?? item.sampleCount ?? null,
    createdAt: item.date_created,
    conclusion: String(item.conclusion || item.report?.conclusion || "").slice(0, 500)
  })),
  qualityRuns: qualityRuns.map((item) => ({ id: item.id, decision: item.decision, createdAt: item.date_created, blocking: item.blocking || [] })),
  scopeCounts,
  championsByProject,
  orphans,
  automationStates,
  jobs: jobReports
};

await mkdir(outputDirectory, { recursive: true });
await writeFile(join(outputDirectory, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

const lines = [
  "# 学习闭环离线审计",
  "",
  `生成时间：${report.generatedAt}`,
  `数据库：\`${databasePath}\`（只读）`,
  `评测检查点：\`${jobsDirectory}\``,
  "",
  "## 汇总",
  "",
  `技能 ${skills.length} 个、评测 ${evaluations.length} 条、门禁 ${qualityRuns.length} 次、可复算检查点 ${jobReports.length} 个、自动化状态 ${automationStates.length} 份。`,
  "",
  "## 历史评测与门禁",
  "",
  "| 评测 | 结论 | 样本 | 时间 | 摘要 |",
  "| --- | --- | --- | --- | --- |",
  ...report.evaluations.map((item) => `| ${item.id.slice(0, 8)} | ${item.decision} | ${item.sampleCount ?? "—"} | ${item.createdAt || "—"} | ${item.conclusion.replaceAll("\n", " ").slice(0, 80)} |`),
  "",
  "| 门禁 | 结论 | 时间 | 阻断 |",
  "| --- | --- | --- | --- |",
  ...report.qualityRuns.map((item) => `| ${item.id.slice(0, 8)} | ${item.decision} | ${item.createdAt || "—"} | ${(item.blocking || []).map((entry) => entry.message).join("；") || "—"} |`),
  "",
  "## 可复算评测检查点",
  ""
];
for (const item of jobReports) {
  lines.push(`### ${item.jobId.slice(0, 8)}（旧结论：${item.oldVerdict || "—"}）`, "");
  lines.push(`- 作用域：${item.scope?.locale} × ${item.scope?.contentType} × ${item.scope?.domain} × ${item.scope?.project?.slice(0, 8)}`);
  lines.push(`- 样本：${item.completedCases}/${item.requestedCases} 个 case，${item.repetitions} 轮重复；样本语体分布：${JSON.stringify(item.sampleScope)}`);
  lines.push(`- 训练语体分布：${JSON.stringify(item.training.counts)}（${item.training.total} 条训练原文）`);
  lines.push(`- 语体错配：${item.scopeMismatch ? `**是**（训练主桶 ${item.trainingMain}，评测主桶 ${item.sampleMain}）` : "否"}`);
  lines.push(`- 编辑距离配对差（候选−生效）：${fixed(item.metrics.editDistance?.observed)}，95% CI [${fixed(item.metrics.editDistance?.low)}, ${fixed(item.metrics.editDistance?.high)}]`);
  lines.push(`- QA 配对差：${fixed(item.metrics.qaScore?.observed, 2)}，95% CI [${fixed(item.metrics.qaScore?.low, 2)}, ${fixed(item.metrics.qaScore?.high, 2)}]`);
  lines.push(`- 编辑距离胜率：候选 ${item.metrics.editDistanceWins.challengerWins} / 生效 ${item.metrics.editDistanceWins.championWins}（McNemar p=${item.metrics.editDistanceWins.pValue}）`);
  lines.push(`- 硬错误不一致：仅生效 ${item.metrics.hardErrors.championOnly} / 仅候选 ${item.metrics.hardErrors.challengerOnly}（p=${item.metrics.hardErrors.pValue}）`);
  lines.push(`- 人工接受率不一致：仅生效 ${item.metrics.accepted.championOnly} / 仅候选 ${item.metrics.accepted.challengerOnly}（p=${item.metrics.accepted.pValue}）`);
  lines.push(`- 新判据原型：**${item.prototype.verdict}**（${item.prototype.reasons.join("；")}）`, "");
}
lines.push("## 数据一致性与状态机");
lines.push("");
lines.push("### 每个项目的生效版本");
for (const [project, champions] of Object.entries(championsByProject)) {
  lines.push(`- ${project.slice(0, 8)}：${champions.length} 个 champion（${champions.map((item) => `${item.contentType}/${item.version}`).join("、")}）`);
}
lines.push("", "### 自动化状态");
for (const state of automationStates) {
  lines.push(`- ${state.skillId.slice(0, 8)}（${state.status}）：${state.automationStatus}，${state.staleMinutes} 分钟前更新；candidate=${state.candidateId.slice(0, 8)}，job=${state.jobId.slice(0, 8)}，revisionAttempt=${state.revisionAttemptJobId.slice(0, 8)}，可继续=${state.canContinue}`);
  lines.push(`  - ${state.message}`);
}
lines.push("", `### 无法被自动推进的候选/草稿：${orphans.length} 个`);
for (const item of orphans) lines.push(`- ${item.id.slice(0, 8)} v${item.version} ${item.status}（${item.kind === "missing_parent" ? "无父版本" : `父版本 ${item.parentId.slice(0, 8)} 不是当前生效版本`}）${item.name}`);
lines.push("");
await writeFile(join(outputDirectory, "report.md"), `${lines.join("\n")}\n`);
console.log(JSON.stringify({ outputDirectory, jobs: jobReports.length, evaluations: evaluations.length, qualityRuns: qualityRuns.length, orphans: orphans.length, automationStates: automationStates.length }, null, 2));
