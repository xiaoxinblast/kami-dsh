import test from "node:test";
import assert from "node:assert/strict";
import { selectSkillHoldoutReport } from "../src/learning-engine.mjs";
import { selectProposalTrajectories } from "../src/skill-proposal.mjs";

const scope = { locale: "zh-CN", project: "project-a", contentType: "dialogue", domain: "game" };

function trajectory(id, contentType, overrides = {}) {
  return {
    id,
    locale: "zh-CN",
    project: "project-a",
    contentType,
    domain: "game",
    status: "completed",
    source: `原文-${contentType}-${id}`,
    finalTranslation: `终稿-${id}`,
    humanDecision: { accepted: true, finalTranslation: `终稿-${id}` },
    ...overrides
  };
}

function candidate(contentType, trainingBuckets) {
  return { id: "candidate-1", parentId: "champion-1", contentType, status: "challenger", metadata: trainingBuckets ? { trainingBuckets } : {} };
}

test("留出集按候选训练语体收窄，不再混入其他语体的终稿", () => {
  const trajectories = [
    ...Array.from({ length: 30 }, (_, index) => trajectory(`dialogue-${index}`, "dialogue")),
    ...Array.from({ length: 30 }, (_, index) => trajectory(`ui-${index}`, "ui"))
  ];
  const report = selectSkillHoldoutReport(trajectories, {
    scope, candidate: candidate("dialogue", { dialogue: 30 }), limit: 60, minimum: 20
  });
  assert.equal(report.samples.length, 30, "只取 dialogue 样本");
  assert.ok(report.samples.every((item) => item.contentType === "dialogue"));
  assert.deepEqual(report.buckets, { dialogue: 30 });
  assert.deepEqual(report.requestedBuckets, ["dialogue"]);
  assert.equal(report.missing, 0);
});

test("目标语体样本不足时给出具体缺口，而不是混入其他语体凑数", () => {
  const trajectories = [
    ...Array.from({ length: 5 }, (_, index) => trajectory(`dialogue-${index}`, "dialogue")),
    ...Array.from({ length: 30 }, (_, index) => trajectory(`ui-${index}`, "ui"))
  ];
  const report = selectSkillHoldoutReport(trajectories, {
    scope, candidate: candidate("dialogue", { dialogue: 5 }), limit: 60, minimum: 20
  });
  assert.equal(report.samples.length, 5);
  assert.ok(report.samples.every((item) => item.contentType === "dialogue"));
  assert.equal(report.missing, 15);
  assert.equal(report.missingByBucket.dialogue, 15);
});

test("训练主桶不占多数时不收窄语体，按项目级评测并报告分桶", () => {
  const trajectories = [
    ...Array.from({ length: 10 }, (_, index) => trajectory(`dialogue-${index}`, "dialogue")),
    ...Array.from({ length: 10 }, (_, index) => trajectory(`ui-${index}`, "ui"))
  ];
  const report = selectSkillHoldoutReport(trajectories, {
    scope, candidate: candidate("dialogue", { dialogue: 10, ui: 10 }), limit: 60, minimum: 20
  });
  assert.deepEqual(report.requestedBuckets, []);
  assert.equal(report.samples.length, 20);
  assert.ok(report.buckets.dialogue > 0 && report.buckets.ui > 0);
});

test("候选没有训练语体记录时保持旧行为（按项目全量）", () => {
  const trajectories = [
    ...Array.from({ length: 3 }, (_, index) => trajectory(`dialogue-${index}`, "dialogue")),
    ...Array.from({ length: 3 }, (_, index) => trajectory(`ui-${index}`, "ui"))
  ];
  const report = selectSkillHoldoutReport(trajectories, { scope, candidate: candidate("dialogue", null), limit: 60, minimum: 0 });
  assert.equal(report.samples.length, 6);
  assert.deepEqual(report.requestedBuckets, []);
});

test("留出集继续排除训练来源、重复原文和未人工采纳的轨迹", () => {
  const trajectories = [
    trajectory("training", "dialogue", { source: "重复原文" }),
    trajectory("holdout", "dialogue"),
    trajectory("copy", "dialogue", { source: "原文-dialogue-holdout" }),
    trajectory("machine", "dialogue", { humanDecision: undefined }),
    trajectory("empty-final", "dialogue", { humanDecision: { accepted: true } })
  ];
  const report = selectSkillHoldoutReport(trajectories, {
    scope,
    candidate: { ...candidate("dialogue", { dialogue: 1 }), evidenceIds: ["training"], metadata: { trainingBuckets: { dialogue: 1 }, trainingSources: ["原文-dialogue-holdout"] } },
    limit: 60,
    minimum: 0
  });
  assert.deepEqual(report.samples.map((item) => item.id), []);
});

test("候选生成优先使用与触发 scope 同语体的终稿训练", () => {
  const rows = [
    ...Array.from({ length: 15 }, (_, index) => trajectory(`dialogue-${index}`, "dialogue")),
    ...Array.from({ length: 15 }, (_, index) => trajectory(`ui-${index}`, "ui"))
  ];
  const selected = selectProposalTrajectories(rows, 40, false, { contentType: "dialogue" });
  assert.ok(selected.length > 0);
  assert.ok(selected.every((item) => item.contentType === "dialogue"), "同语体样本足够时不应混入 UI 终稿");
});
