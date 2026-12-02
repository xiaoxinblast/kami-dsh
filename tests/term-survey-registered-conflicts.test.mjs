import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { alignSurveyToHumanFinal, findRegisteredTermConflicts, pendingCandidateFromRegisteredConflict, pendingCandidateFromUnresolved } from "../src/term-survey.mjs";
import { markedSurveyTerms } from "../src/term-memory-survey.mjs";
import { normalizeSource } from "../src/text.mjs";

/**
 * 审校回填后处理：正式术语库已登记的术语被人工终稿改译时，
 * 必须交给待审核，不能因为"库里已有"就静默放过，更不能自动改写正式库。
 */

const source = (await readFile(new URL("../server.mjs", import.meta.url), "utf8")).replace(/\r\n/gu, "\n");
const block = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const code = block("async function applyTermSurveyToReview(", "/**\n * 术语候选的公共落地");

function harness({ terms = [], termSurvey = null, model } = {}) {
  const applied = [{ segment: { id: "seg-1", result: { humanReview: { previousTranslation: "解锁技能核心" } } }, pair: { source: "スキルコアを解放する", target: "解放技能晶核" } }];
  const run = {
    batchId: "batch-1", locale: "zh-CN", contentType: "general", domain: "game",
    runnerOptions: { ...(termSurvey ? { termSurvey } : {}), workingGlossary: { terms: [] } },
    segments: [{ id: "seg-1", source: "スキルコアを解放する", translation: "解放技能晶核", accepted: true, selected: true, result: { humanReview: { previousTranslation: "解锁技能核心" } } }]
  };
  const calls = { persist: [], model: [] };
  const context = vm.createContext({
    normalizeSource,
    getProjectAssets: async () => ({ assets: { terms } }),
    markedSurveyTerms,
    alignSurveyToHumanFinal,
    findRegisteredTermConflicts,
    pendingCandidateFromUnresolved,
    pendingCandidateFromRegisteredConflict,
    resolveSurveyTargetsWithModel: async ({ items }) => {
      calls.model.push(items);
      if (typeof model === "function") return model(items);
      return { matches: [] };
    },
    persistTermCandidateInputs: async (args) => {
      calls.persist.push(args);
      return {
        autoWritten: 0, pendingReview: (args.presetPending || []).length + (args.inputs || []).length,
        unmatched: 0, libraryName: "项目术语库", warning: "", batchId: "preview-1",
        items: [
          ...(args.inputs || []).map((item) => ({ source: item.source, target: item.target, action: "pending_review", reason: "与库里已有译法冲突" })),
          ...(args.presetPending || []).map((item) => ({ source: item.source, target: item.target, action: "pending_review", reason: item.reason }))
        ]
      };
    },
    getBatchRun: async () => run,
    saveBatchRun: async () => {},
    console: { error: () => {} }
  });
  vm.runInContext(code, context);
  return { run, applied, calls, call: (options = {}) => context.applyTermSurveyToReview({ run, projectId: "project-1", filename: "review.xliff", applied, scope: { contentType: "general", domain: "game", project: "project-1" }, ...options }) };
}

test("正式库已登记术语被终稿改译：模型定位到新写法后生成待审候选，不自动入库", async () => {
  const h = harness({
    terms: [{ source: "スキルコア", target: "技能核心" }],
    model: () => ({ matches: [{ source: "スキルコア", target: "技能晶核", confidence: 0.95, humanFinalVerified: true, verbatim: false }] })
  });
  const result = await h.call();
  assert.equal(result.registeredConflicts, 1, "回填要发现正式库已登记术语的终稿差异");
  assert.equal(result.registeredConflictResolved, 1);
  const [input] = h.calls.persist[0].inputs;
  assert.equal(input.source, "スキルコア");
  assert.equal(input.target, "技能晶核", "候选要用人工终稿里的实际写法");
  assert.equal(input.humanFinalVerified, true);
  assert.equal(input.verbatim, false);
  assert.match(input.reason, /正式术语库登记为「技能核心」，人工终稿改用「技能晶核」/u);
  assert.equal(result.review.conflicts[0].libraryTarget, "技能核心");
  assert.equal(result.review.conflicts[0].humanTarget, "技能晶核");
  assert.equal(result.review.conflicts[0].action, "pending_review");
  assert.equal(result.review.stats.registeredConflicts, 1);
  assert.equal(result.review.stats.registeredConflictPending, 0);
});

test("模型定位不到终稿实际写法时，仍转成待审候选，保留库中译法与终稿片段", async () => {
  const h = harness({ terms: [{ source: "スキルコア", target: "技能核心" }], model: () => ({ matches: [] }) });
  const result = await h.call();
  assert.equal(result.registeredConflictPending, 1);
  const [pending] = h.calls.persist[0].presetPending;
  assert.equal(pending.source, "スキルコア");
  assert.equal(pending.target, "技能核心", "没定位到新写法时先保留库中译法");
  assert.match(pending.reason, /正式术语库登记为「技能核心」/u);
  assert.equal(pending.evidence.type, "registered_term_differs");
  assert.equal(pending.evidence.targetExcerpt, "解放技能晶核");
  assert.equal(result.review.conflicts[0].humanTarget, "");
  assert.equal(result.review.conflicts[0].action, "pending_review");
});

test("术语对齐模型不可用时不能丢：整批已登记术语冲突转待审核并写警告", async () => {
  const h = harness({ terms: [{ source: "スキルコア", target: "技能核心" }], model: () => { throw new Error("offline"); } });
  const result = await h.call();
  assert.match(result.warning, /已登记术语的终稿差异全部转待审核/u);
  assert.equal(result.registeredConflictPending, 1);
  assert.equal(h.calls.persist[0].presetPending.length, 1);
});

test("没有翻译期普查候选时，正式库已登记术语的终稿差异仍要核对", async () => {
  const h = harness({ terms: [{ source: "スキルコア", target: "技能核心" }], termSurvey: { version: 2, terms: [] }, model: () => ({ matches: [{ source: "スキルコア", target: "技能晶核", confidence: 0.96 }] }) });
  const result = await h.call();
  assert.equal(result.surveyed, 0);
  assert.equal(h.calls.persist.length, 1, "不能因为普查候选为空就跳过已登记术语核对");
  assert.equal(result.registeredConflicts, 1);
});

test("终稿采用库中译法时不报冲突，也不生成待审", async () => {
  const h = harness({ terms: [{ source: "スキルコア", target: "技能晶核" }], model: () => ({ matches: [] }) });
  const result = await h.call();
  assert.equal(result.registeredConflicts, 0);
  assert.equal(h.calls.persist.length, 0);
  assert.equal(h.calls.model.length, 0, "本地就能确认一致时不必调用模型");
  assert.deepEqual(result.review?.conflicts ?? [], []);
});
