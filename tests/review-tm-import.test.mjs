import test from "node:test";
import assert from "node:assert/strict";
import { isConfirmedReviewStatus, planReviewTmImport, summarizeReviewTmPlan } from "../src/review-tm-import.mjs";

function trajectory(id, source, entryKey = "", overrides = {}) {
  return {
    id,
    source,
    project: "project-1",
    locale: "zh-CN",
    batchId: "batch-1",
    contentType: "dialogue",
    domain: "game",
    finalTranslation: "机器稿",
    humanDecision: {},
    contextPack: entryKey ? { entryKey } : {},
    assetRefs: {},
    events: [],
    ...overrides
  };
}

function pair(source, target, { status = "Reviewer1Confirmed", entryKey = "", entryId = "" } = {}) {
  return { source, target, status, entryKey, entryId };
}

test("只把已审校确认的条目当人工终稿", () => {
  assert.equal(isConfirmedReviewStatus("Reviewer1Confirmed"), true);
  assert.equal(isConfirmedReviewStatus("ManuallyConfirmed"), true);
  assert.equal(isConfirmedReviewStatus("Pretranslated"), false);
  assert.equal(isConfirmedReviewStatus(""), false);

  const plan = planReviewTmImport({
    files: [{ filename: "a.mqxliff", pairs: [pair("原文一", "译文一"), pair("原文二", "译文二", { status: "Pretranslated" }), pair("原文三", "译文三", { status: "" })] }],
    trajectories: [trajectory("t1", "原文一")]
  });
  assert.equal(plan.entries.length, 1);
  assert.equal(plan.skippedUnconfirmed, 2);
  assert.equal(plan.matched[0].trajectory.id, "t1");
});

test("优先按 context ID 唯一匹配，其次按原文唯一匹配", () => {
  const plan = planReviewTmImport({
    files: [{ filename: "b.mqxliff", pairs: [pair("原文一", "译文一", { entryKey: "CTX_A" }), pair("原文二", "译文二")] }],
    trajectories: [trajectory("t1", "原文一", "CTX_A"), trajectory("t2", "原文二")]
  });
  assert.equal(plan.matched.length, 2);
  assert.equal(plan.strong, 1);
  assert.equal(plan.medium, 1);
  assert.equal(plan.matched[0].method, "entry_key");
  assert.equal(plan.matched[1].method, "unique_source");
});

test("同一原文对应多条学习轨迹时列歧义，不自动匹配", () => {
  const plan = planReviewTmImport({
    files: [{ filename: "c.mqxliff", pairs: [pair("重复原文", "译文")] }],
    trajectories: [trajectory("t1", "重复原文"), trajectory("t2", "重复原文")]
  });
  assert.equal(plan.matched.length, 0);
  assert.equal(plan.ambiguous.length, 1);
  assert.match(plan.ambiguous[0].reason, /出现多次/);
  assert.equal(plan.unmatched.length, 0);
});

test("已采纳且译文相同标记未变化，译文不同则更新", () => {
  const accepted = trajectory("t1", "原文一", "CTX", { humanDecision: { accepted: true, finalTranslation: "旧人工终稿" } });
  const same = planReviewTmImport({ files: [{ filename: "d.mqxliff", pairs: [pair("原文一", "旧人工终稿", { entryKey: "CTX" })] }], trajectories: [accepted] });
  assert.equal(same.matched.length, 1);
  assert.equal(same.unchanged, 1);

  const changed = planReviewTmImport({ files: [{ filename: "d.mqxliff", pairs: [pair("原文一", "新人工终稿", { entryKey: "CTX" })] }], trajectories: [accepted] });
  assert.equal(changed.matched.length, 1);
  assert.equal(changed.unchanged, 0);
});

test("同一学习轨迹被多份终稿重复指向时只取第一条", () => {
  const plan = planReviewTmImport({
    files: [
      { filename: "a.mqxliff", pairs: [pair("原文一", "译文一", { entryKey: "CTX" })] },
      { filename: "b.mqxliff", pairs: [pair("原文一", "译文二", { entryKey: "CTX" })] }
    ],
    trajectories: [trajectory("t1", "原文一", "CTX")]
  });
  assert.equal(plan.matched.length, 1);
  assert.equal(plan.ambiguous.length, 1);
  assert.match(plan.ambiguous[0].reason, /重复指向/);
});

test("报告字段与预演/正式导入共用", () => {
  const plan = planReviewTmImport({
    files: [{ filename: "e.mqxliff", pairs: [pair("原文一", "译文一"), pair("未知原文", "译文"), pair("原文一", "译文三")] }],
    trajectories: [trajectory("t1", "原文一")]
  });
  const summary = summarizeReviewTmPlan(plan);
  assert.equal(summary.files, 1);
  assert.equal(summary.entries, 3);
  assert.equal(summary.matched, 1);
  assert.equal(summary.unmatched, 1);
  assert.equal(summary.ambiguous, 1);
  assert.ok(Array.isArray(summary.ambiguousItems));
  assert.ok(Array.isArray(summary.unmatchedItems));
});
