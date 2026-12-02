import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkbench } from "../dsh/workbench.mjs";
import { workspaceFs } from "./helpers/workspace-fs.mjs";
import { getBatchRun, saveAsset, saveBatchRun } from "../src/store.mjs";

/**
 * 端到端：正式术语库已经登记过的源词，人工终稿改了译法后回填。
 * 这类词不会进入翻译期普查，回填必须单独核对：只生成待审核候选，
 * 正式库保持原状，等人工在待审核里确认。
 */
test("正式库已登记术语被人工终稿改译：回填转待审并保留库中译法", { timeout: 30000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "kami-registered-conflict-")), cwd = join(directory, "workspace");
  await mkdir(cwd);
  const { fs, close } = await workspaceFs(), calls = [];
  const wb = await createWorkbench({ dataDirectory: join(directory, "data"), modelAdapter: async (messages, options) => {
    calls.push(options.requestLabel);
    if (options.requestLabel === "术语对齐") {
      const content = String(messages.at(-1).content);
      const items = JSON.parse(content.slice(content.lastIndexOf("\n[{") + 1));
      assert.equal(items[0].source, "星屑結晶");
      assert.equal(items[0].suggestedTarget, "星尘结晶", "提示里要带库中译法，模型才知道在终稿里找的是改写后的写法");
      return { content: '{"matches":[{"source":"星屑結晶","found":true,"target":"星光晶","confidence":0.99,"reason":"终稿写作星光晶"}]}' };
    }
    throw new Error(`Unexpected model request: ${options.requestLabel}`);
  } });
  const context = { cwd, fs, human: true };
  const sources = ["星屑結晶を使う。", "月の鍵を使う。"];
  const xml = (targets = []) => `<xliff version="1.2"><file original="terms"><body>${sources.map((source, i) => `<trans-unit id="${i + 1}"><source>${source}</source><target>${targets[i] || ""}</target></trans-unit>`).join("")}</body></file></xliff>`;
  try {
    const state = await wb.workspace({ action: "bind", name: "已登记术语回填" }, context), projectId = state.project.id;
    const master = state.libraries.find((library) => library.kind === "translation_memory" && library.role === "master");
    const termLibrary = state.libraries.find((library) => library.kind === "term_base");
    assert.ok(master && termLibrary, "默认库应包含主 TM 和术语库");
    await saveAsset("zh-CN", { source: "星屑結晶", target: "星尘结晶", projectId, libraryId: termLibrary.id, status: "approved" });

    await writeFile(join(cwd, "source.mqxliff"), xml());
    const { batchId } = await wb.importFile({ path: "source.mqxliff" }, context), run = await getBatchRun(batchId);
    const machine = ["使用星尘结晶。", "使用月之钥匙。"];
    // 术语已在正式库里，翻译期普查会跳过它，所以批次上没有任何普查候选。
    await saveBatchRun({ ...run, contentType: "ui", runState: "completed", segments: run.segments.map((segment, index) => ({ ...segment, status: "done", translation: machine[index], result: {} })) });

    await writeFile(join(cwd, "reviewed.mqxliff"), xml(["使用星光晶。", "使用月之钥匙。"]));
    const reviewed = await wb.perform({ action: "review-final", batchId, projectId, path: "reviewed.mqxliff", libraryId: master.id }, context);
    assert.ok(calls.includes("术语对齐"), `回填要核对已登记术语的终稿差异：${JSON.stringify(reviewed.termSurvey)}`);
    assert.equal(reviewed.termSurvey.surveyed, 0, "翻译期没有候选");
    assert.equal(reviewed.termSurvey.registeredConflicts, 1, "正式库已登记术语的终稿差异要报出来");
    assert.equal(reviewed.termSurvey.registeredConflictResolved, 1, "模型在终稿里定位到了新写法");
    assert.equal(reviewed.termSurvey.autoWritten, 0, "已登记术语的冲突不能自动改写正式库");
    assert.equal(reviewed.termSurvey.pendingReview, 1, "冲突要转待审核");
    const [conflict] = reviewed.termSurvey.review.conflicts;
    assert.equal(conflict.source, "星屑結晶");
    assert.equal(conflict.libraryTarget, "星尘结晶");
    assert.equal(conflict.humanTarget, "星光晶");
    assert.equal(conflict.action, "pending_review");

    // 正式库没有被回填改写，等人工在待审核里确认。
    const entries = await wb.invoke({ path: `/api/library-entries?projectId=${projectId}&kind=term` }, context);
    assert.ok(entries.items.some((item) => item.source === "星屑結晶" && item.target === "星尘结晶"));
    assert.ok(!entries.items.some((item) => item.source === "星屑結晶" && item.target === "星光晶"), "冲突不能自动入正式库");

    // 待审核任务要能看到"库中译法 / 终稿写法"的依据。
    const tasks = await wb.invoke({ path: `/api/tasks?limit=100&projectId=${encodeURIComponent(projectId)}` }, context);
    const pendingTask = (Array.isArray(tasks) ? tasks : tasks.tasks || []).find((task) => task.taskType === "term_import" && task.status === "review");
    assert.ok(pendingTask, `应生成术语待审核任务：${JSON.stringify(tasks.tasks || tasks)}`);
    assert.equal(pendingTask.payload?.candidateCount, 1);

    // 术语普查页要能看到这条冲突（库中译法 / 终稿实际写法 / 处理结果）。
    const detail = await wb.invoke({ path: `/api/batch/run/${batchId}?projectId=${projectId}` }, context);
    const row = detail.termSurvey?.terms?.find((item) => item.source === "星屑結晶");
    assert.ok(row, "冲突行要出现在术语普查列表里");
    assert.equal(row.registeredConflict, true);
    assert.equal(row.library.target, "星尘结晶");
    assert.equal(row.suggestedTarget, "星光晶");
    assert.equal(row.outcome.action, "pending_review");
    assert.match(row.outcome.reason, /人工终稿改用「星光晶」/u);
    assert.equal(detail.termSurvey.stats.registeredConflicts, 1);
  } finally { await wb.close(); await close(); await rm(directory, { recursive: true, force: true }); }
});
