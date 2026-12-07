/**
 * 学习闭环数据修复：把历史遗留下来的孤儿候选、并存 champion 和卡住的
 * automation 状态整理成可继续工作的状态。默认只读演练，加 --apply 才写库。
 *
 * 用法：
 *   node scripts/repair-learning-state.mjs [--db <kami.sqlite>] [--apply] [--json]
 *
 * 写库前会先把数据库备份到同目录 backups/ 下；建议在停止 DSH Host 后执行。
 * 不删除任何历史记录，只更新 translation_skills 的状态与 metadata。
 */
import { DatabaseSync } from "node:sqlite";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const dshHome = process.env.DSH_HOME || join(homedir(), ".dsh");
const databasePath = option("--db") || join(dshHome, "kami-dsh", "desktop", "kami.sqlite");
const apply = args.includes("--apply");
const jsonOutput = args.includes("--json");
const jobsDirectory = join(dirname(databasePath), "learning", "jobs");
const STALE_MINUTES = 60;

function readSkills(db) {
  return db.prepare("select id, body from records where collection = 'translation_skills'").all().map((row) => ({ id: row.id, body: JSON.parse(row.body) }));
}

async function activeJobCandidates() {
  const active = new Set();
  try {
    for (const file of await readdir(jobsDirectory)) {
      if (!file.endsWith(".json")) continue;
      try {
        const job = JSON.parse(await readFile(join(jobsDirectory, file), "utf8"));
        if (["queued", "running", "interrupted"].includes(String(job.status))) active.add(String(job.challengerId || ""));
      } catch { /* 损坏检查点不影响修复 */ }
    }
  } catch { /* 没有 jobs 目录 */ }
  return active;
}

async function readJob(jobId) {
  try { return JSON.parse(await readFile(join(jobsDirectory, `${jobId}.json`), "utf8")); }
  catch { return null; }
}

/** 计算修复后的完整 body；返回需要写的更新与人类可读的变化记录。 */
async function buildPlan(skills) {
  const active = await activeJobCandidates();
  const next = new Map(skills.map((skill) => [skill.id, JSON.parse(JSON.stringify(skill.body))]));
  const records = [];
  const championsByProject = new Map();
  for (const skill of skills) {
    if (skill.body.status !== "champion") continue;
    const project = String(skill.body.project || "default");
    championsByProject.set(project, [...(championsByProject.get(project) || []), skill]);
  }

  // 1) 每个项目只保留一个 active champion（取最近更新的一版），其余转 inactive。
  const keepChampion = new Map();
  for (const [project, champions] of championsByProject) {
    const sorted = [...champions].sort((left, right) => String(right.body.date_updated || right.body.date_created || "").localeCompare(String(left.body.date_updated || left.body.date_created || "")));
    keepChampion.set(project, sorted[0].id);
    for (const extra of sorted.slice(1)) {
      const body = next.get(extra.id);
      body.status = "inactive";
      body.metadata = { ...(body.metadata || {}), legacyReason: "历史多语体并存 champion，已合并为项目级生效版本" };
      body.date_updated = new Date().toISOString();
      records.push({ kind: "extra_champion", project, skillId: extra.id, contentType: extra.body.content_type, version: extra.body.version });
    }
  }

  // 2) 孤儿候选：父版本不是当前 champion（或没有父版本）且没有进行中的评测。
  for (const skill of skills) {
    const body = next.get(skill.id);
    if (!["challenger", "draft"].includes(String(body.status))) continue;
    if (active.has(String(skill.id))) continue;
    const project = String(body.project || "default");
    const championId = keepChampion.get(project);
    if (!championId) continue;
    const parentId = String(body.parent_id || "");
    if (parentId === championId) continue;
    body.status = "inactive";
    body.metadata = { ...(body.metadata || {}), legacyReason: parentId ? "父版本已不是当前生效版本" : "缺少父版本，无法进入晋升流程" };
    body.date_updated = new Date().toISOString();
    records.push({ kind: "orphan_candidate", project, skillId: skill.id, version: body.version, parentId: parentId || null });
  }

  // 3) automation 状态：统一收敛到 champion 记录，清掉过期 revisionAttempt，超时中断转可操作状态。
  // 没有实际变化时不要写 date_updated：否则脚本永远计划一条"更新"，无法幂等演练。
  for (const skill of skills) {
    const holder = next.get(skill.id);
    const project = String(holder.project || "default");
    const championId = keepChampion.get(project);
    if (!championId) continue;
    const holderState = holder.metadata?.learningAutomation;
    if (!holderState) continue;
    const champion = next.get(championId);
    const target = holder.id === championId ? holder : champion;
    const beforeState = JSON.stringify(target.metadata?.learningAutomation || null);
    let state = { ...(target.metadata?.learningAutomation || {}) };
    let targetChanged = false;
    if (holder.id !== championId) {
      // 历史 bug：状态被写到候选记录上。只有更新的状态才覆盖 champion 的旧状态。
      if (!state.updatedAt || String(holderState.updatedAt || "") > String(state.updatedAt || "")) {
        state = { ...holderState };
        targetChanged = true;
      }
      delete holder.metadata.learningAutomation;
      holder.date_updated = new Date().toISOString();
      records.push({ kind: "automation_state_moved", project, fromSkillId: holder.id, toSkillId: championId, status: String(holderState.status || "") });
    }
    const status = String(state.status || "");
    const updatedAt = state.updatedAt ? Date.parse(state.updatedAt) : NaN;
    const stale = Number.isFinite(updatedAt) && Date.now() - updatedAt > STALE_MINUTES * 60_000;
    if (stale && ["proposing", "revising", "evaluating", "gating"].includes(status)) {
      state.status = "blocked";
      state.message = `${state.message || ""}（已超时暂停，可手动继续）`.trim();
      state.canContinue = true;
      targetChanged = true;
      records.push({ kind: "stale_automation_paused", project, skillId: target.id, previousStatus: status, updatedAt: state.updatedAt || null });
    }
    if (state.revisionAttemptJobId) {
      const job = await readJob(state.revisionAttemptJobId);
      if (!job || ["completed", "failed"].includes(String(job.status))) {
        records.push({ kind: "clear_revision_attempt", project, skillId: target.id, jobId: state.revisionAttemptJobId, jobStatus: job?.status || "missing" });
        delete state.revisionAttemptJobId;
        delete state.revisionAttemptAt;
        targetChanged = true;
      }
    }
    if (targetChanged || JSON.stringify(state) !== beforeState) {
      target.metadata = { ...(target.metadata || {}), learningAutomation: state };
      target.date_updated = new Date().toISOString();
    }
  }

  const updates = [];
  for (const skill of skills) {
    const before = JSON.stringify(skill.body);
    const after = JSON.stringify(next.get(skill.id));
    if (before !== after) updates.push({ id: skill.id, body: next.get(skill.id) });
  }
  return { updates, records };
}

async function main() {
  const db = new DatabaseSync(databasePath, apply ? { timeout: 15_000 } : { readOnly: true, timeout: 15_000 });
  const skills = readSkills(db);
  const { updates, records } = await buildPlan(skills);
  const report = {
    generatedAt: new Date().toISOString(),
    databasePath,
    dryRun: !apply,
    summary: {
      skills: skills.length,
      plannedUpdates: updates.length,
      extraChampions: records.filter((item) => item.kind === "extra_champion").length,
      orphanCandidates: records.filter((item) => item.kind === "orphan_candidate").length,
      movedAutomationStates: records.filter((item) => item.kind === "automation_state_moved").length,
      staleAutomationPaused: records.filter((item) => item.kind === "stale_automation_paused").length,
      clearedRevisionAttempts: records.filter((item) => item.kind === "clear_revision_attempt").length
    },
    records
  };
  if (apply) {
    const { backup } = await import("node:sqlite");
    const backupPath = join(dirname(databasePath), "backups", `kami-learning-repair-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
    await mkdir(dirname(backupPath), { recursive: true });
    await backup(db, backupPath);
    report.backupPath = backupPath;
    db.exec("BEGIN IMMEDIATE");
    try {
      const statement = db.prepare("update records set body = ? where collection = 'translation_skills' and id = ?");
      for (const update of updates) statement.run(JSON.stringify(update.body), update.id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
  }
  db.close();
  if (jsonOutput) { console.log(JSON.stringify(report, null, 2)); return; }
  console.log(`学习状态修复（${report.dryRun ? "演练，不写库" : "已写库"}）`);
  console.log(`数据库：${report.databasePath}`);
  console.log(`技能 ${report.summary.skills} 个；计划更新 ${report.summary.plannedUpdates} 条`);
  console.log(`  历史并存 champion：${report.summary.extraChampions}`);
  console.log(`  无法自动推进的候选：${report.summary.orphanCandidates}`);
  console.log(`  迁移到 champion 的 automation 状态：${report.summary.movedAutomationStates}`);
  console.log(`  超时暂停的 automation 状态：${report.summary.staleAutomationPaused}`);
  console.log(`  清理过期 revisionAttempt：${report.summary.clearedRevisionAttempts}`);
  for (const item of records) console.log(`  - ${JSON.stringify(item)}`);
  if (report.dryRun) console.log("确认无误后加 --apply 执行；写库前会自动备份。");
  if (report.backupPath) console.log(`备份：${report.backupPath}`);
}

await main();
