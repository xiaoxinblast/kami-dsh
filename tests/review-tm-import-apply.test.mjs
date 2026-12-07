import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkbench } from "../dsh/workbench.mjs";
import { getLearningTrajectory, getMemories, getResourceLibraries, saveLearningTrajectory, saveResourceLibrary } from "../src/store.mjs";

function pair(source, target, entryKey) {
  return { source, target, status: "Reviewer1Confirmed", entryKey, entryId: "1" };
}

test("审校终稿导入主 TM：预演不写库，确认后写主 TM 并接回学习轨迹，重复导入幂等", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kami-review-tm-"));
  const workbench = await createWorkbench({ dataDirectory: directory, modelAdapter: async () => ({ content: "译文" }) });
  const { importReviewTm } = await import("../server.mjs");
  try {
    const { project } = await workbench.invoke({ path: "/api/projects", method: "POST", body: { name: "审校导入" } }, { human: true });
    const libraries = await getResourceLibraries(project.id);
    const master = libraries.find((item) => item.kind === "translation_memory" && item.role === "master")
      || await saveResourceLibrary({ projectId: project.id, name: "主 TM", kind: "translation_memory", role: "master", enabled: true, priority: 1 });
    const scope = { locale: "zh-CN", project: project.id, contentType: "dialogue", domain: "game" };
    const first = await saveLearningTrajectory({ ...scope, source: "原文一", initialTranslation: "机器一", finalTranslation: "机器一", status: "completed",
      contextPack: { entryKey: "CTX_1" }, assetRefs: { sourceFile: "合并1.mqxliff" }, events: [] });
    const second = await saveLearningTrajectory({ ...scope, source: "原文二", initialTranslation: "机器二", finalTranslation: "机器二", status: "completed",
      contextPack: { entryKey: "CTX_2" }, assetRefs: { sourceFile: "拆分2.mqxliff" }, events: [] });
    const files = [
      { filename: "拆分1.mqxliff", pairs: [pair("原文一", "人工一", "CTX_1")] },
      { filename: "拆分2.mqxliff", pairs: [pair("原文二", "人工二", "CTX_2")] }
    ];
    const memories = () => getMemories("zh-CN", { projectId: project.id, limit: 50 });

    const preview = await importReviewTm({ projectId: project.id, files, dryRun: true });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.matched, 2);
    assert.equal(preview.files, 2);
    assert.equal(preview.library.id, master.id);
    assert.equal((await memories()).length, 0, "预演不得写主 TM");
    assert.equal((await getLearningTrajectory(first.id)).humanDecision?.accepted, undefined, "预演不得改学习轨迹");

    const applied = await importReviewTm({ projectId: project.id, files, dryRun: false });
    assert.equal(applied.dryRun, false);
    assert.equal(applied.written, 2);
    assert.equal(applied.linked, 2);
    const saved = await memories();
    assert.equal(saved.length, 2);
    assert.ok(saved.every((item) => item.qualityStatus === "human_approved"));
    assert.deepEqual(saved.map((item) => item.target).sort(), ["人工一", "人工二"].sort());
    const linked = await getLearningTrajectory(first.id);
    assert.equal(linked.humanDecision.accepted, true);
    assert.equal(linked.humanDecision.finalTranslation, "人工一");
    assert.equal(linked.humanDecision.machineTranslation, "机器一");

    // 同一批文件再导入：已采纳且译文相同，不重复写、不重复记事件。
    const again = await importReviewTm({ projectId: project.id, files, dryRun: false });
    assert.equal(again.unchanged, 2);
    assert.equal(again.linked, 0);
    assert.equal(again.updated, 0);
    assert.equal((await memories()).length, 2);
  } finally {
    await workbench.close();
    await rm(directory, { recursive: true, force: true });
  }
});
