import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/repair-learning-state.mjs", import.meta.url));

function createDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE records (
    collection TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
    PRIMARY KEY(collection, id)
  );`);
  const insert = db.prepare("INSERT INTO records VALUES (?, ?, ?)");
  const skill = (id, body) => insert.run("translation_skills", id, JSON.stringify({ id, ...body }));
  skill("champion-old", { project: "p1", target_locale: "zh-CN", status: "champion", version: 1, parent_id: null, date_created: "2026-01-01T00:00:00.000Z", date_updated: "2026-01-01T00:00:00.000Z", metadata: {} });
  skill("champion-new", { project: "p1", target_locale: "zh-CN", status: "champion", version: 1, parent_id: null, date_created: "2026-02-01T00:00:00.000Z", date_updated: "2026-02-01T00:00:00.000Z", metadata: {} });
  skill("orphan", { project: "p1", target_locale: "zh-CN", status: "challenger", version: 4, parent_id: "champion-old", date_created: "2026-03-01T00:00:00.000Z", date_updated: "2026-03-01T00:00:00.000Z",
    metadata: { learningAutomation: { status: "proposing", message: "正在准备候选", updatedAt: "2026-01-02T00:00:00.000Z", revisionAttemptJobId: "missing-job" } } });
  db.close();
}

function readSkill(path, id) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return JSON.parse(db.prepare("select body from records where collection='translation_skills' and id=?").get(id).body); }
  finally { db.close(); }
}

function run(path, args) {
  const result = spawnSync(process.execPath, [script, "--db", path, "--json", ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("修复脚本默认演练不写库，--apply 后才整理 champion、孤儿与卡住的自动化状态", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kami-learning-repair-"));
  const databasePath = join(directory, "kami.sqlite");
  try {
    createDatabase(databasePath);
    const before = readSkill(databasePath, "champion-old");
    const dryRun = run(databasePath, []);
    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.summary.extraChampions, 1);
    assert.equal(dryRun.summary.orphanCandidates, 1);
    assert.equal(dryRun.summary.movedAutomationStates, 1);
    assert.equal(readSkill(databasePath, "champion-old").status, before.status, "演练不得写库");

    const applied = run(databasePath, ["--apply"]);
    assert.equal(applied.dryRun, false);
    assert.ok(applied.backupPath, "写库前必须先备份");
    assert.equal(readSkill(databasePath, "champion-old").status, "inactive");
    assert.equal(readSkill(databasePath, "champion-new").status, "champion");
    assert.equal(readSkill(databasePath, "orphan").status, "inactive");
    const champion = readSkill(databasePath, "champion-new");
    assert.equal(champion.metadata.learningAutomation.status, "blocked");
    assert.equal(champion.metadata.learningAutomation.canContinue, true);
    assert.equal(Object.hasOwn(champion.metadata.learningAutomation, "revisionAttemptJobId"), false);
    assert.equal(Object.hasOwn(readSkill(databasePath, "orphan").metadata, "learningAutomation"), false);
    const rerun = run(databasePath, []);
    assert.equal(rerun.summary.plannedUpdates, 0, "修复后再次演练不应再产生变更");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
