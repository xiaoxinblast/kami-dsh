import test from "node:test";
import assert from "node:assert/strict";
import {
  PROPOSAL_DIRECTIONS,
  SCREENING_LIMITS,
  evaluateScreeningMetrics,
  rankScreenedCandidates,
  selectScreeningCases,
  summarizeScreening
} from "../src/proposal-planning.mjs";

function trajectory(id, source, contentType, humanFinal = `终稿${id}`) {
  return { id, source, contentType, humanDecision: { accepted: true, finalTranslation: humanFinal }, finalTranslation: `机器${id}` };
}

test("一轮探索覆盖多个方向，修订方向由调用方指定", () => {
  assert.ok(PROPOSAL_DIRECTIONS.length >= 2);
  assert.deepEqual(PROPOSAL_DIRECTIONS.map((item) => item.id), ["context", "fluency", "retrieval"]);
});

test("快筛样本按语体轮转、去重并过滤没有人工终稿的轨迹", () => {
  const trajectories = [
    trajectory("a", "原文A", "dialogue"),
    trajectory("b", "原文B", "dialogue"),
    trajectory("c", "原文C", "ui"),
    { id: "d", source: "原文D", contentType: "ui", finalTranslation: "机器稿" },
    trajectory("e", "原文A", "dialogue")
  ];
  const cases = selectScreeningCases(trajectories, { limit: 4 });
  assert.equal(cases.length, 3, "重复原文与没有人工终稿的轨迹不进入快筛");
  assert.deepEqual(cases.map((item) => item.id).sort(), ["a", "b", "c"]);
  assert.ok(cases.every((item) => item.humanFinal.startsWith("终稿")));
  assert.equal(new Set(cases.map((item) => item.source)).size, cases.length, "同一原文只取一次");
});

function sampleSet(edit, qa, hard) {
  return { samples: Array.from({ length: 4 }, (_, index) => ({ editDistance: edit, qaScore: qa, hardErrorCount: index < hard ? 1 : 0 })) };
}

test("快筛淘汰硬错误、编辑距离和 QA 明显退步的候选", () => {
  const champion = sampleSet(0.3, 96, 0);
  assert.equal(evaluateScreeningMetrics({ champion, candidate: sampleSet(0.3, 96, 0) }).passed, true);
  assert.equal(evaluateScreeningMetrics({ champion, candidate: sampleSet(0.3, 96, SCREENING_LIMITS.maxHardErrorIncrease + 1) }).passed, false);
  assert.equal(evaluateScreeningMetrics({ champion, candidate: sampleSet(0.3 + SCREENING_LIMITS.maxEditDistanceRegression + 0.01, 96, 0) }).passed, false);
  assert.equal(evaluateScreeningMetrics({ champion, candidate: sampleSet(0.3, 96 - SCREENING_LIMITS.maxQaDrop - 1, 0) }).passed, false);
  assert.equal(evaluateScreeningMetrics({ champion, candidate: { samples: [] } }).passed, false);
});

test("快筛择优：通过的候选里挑编辑距离改善最大的", () => {
  const champion = sampleSet(0.3, 96, 0);
  const candidates = [
    { direction: "context", passed: true, score: evaluateScreeningMetrics({ champion, candidate: sampleSet(0.29, 96, 0) }).score },
    { direction: "fluency", passed: true, score: evaluateScreeningMetrics({ champion, candidate: sampleSet(0.27, 96, 0) }).score },
    { direction: "retrieval", passed: false, score: 99 }
  ];
  const chosen = rankScreenedCandidates(candidates);
  assert.equal(chosen.direction, "fluency");
  assert.equal(rankScreenedCandidates(candidates.filter((item) => !item.passed)), null, "全部淘汰时不硬选");
});

test("快筛摘要说明每个方向的通过/淘汰", () => {
  const text = summarizeScreening({ candidates: [{ direction: "context", directionLabel: "上下文与指代", passed: true }, { direction: "fluency", directionLabel: "中文语序与自然度", passed: false }] });
  assert.match(text, /2 个方向/);
  assert.match(text, /上下文与指代通过/);
  assert.match(text, /中文语序与自然度淘汰/);
});

test("失败案例优先进入快筛样本，并按修复数量择优", () => {
  const trajectories = [
    trajectory("a", "原文A", "dialogue", "终稿A"),
    trajectory("b", "原文B", "dialogue", "终稿B"),
    trajectory("c", "原文C", "ui", "终稿C")
  ];
  const cases = selectScreeningCases(trajectories, { limit: 3, priorityIds: ["c", "a"] });
  assert.equal(cases[0].id, "c");
  assert.equal(cases[0].focus, true);
  assert.equal(cases[1].id, "a");
  assert.equal(cases[1].focus, true);
  assert.equal(cases[2].id, "b");
  assert.ok(!cases[2].focus);

  const champion = { samples: [{ caseId: "c", editDistance: 0.4, qaScore: 90, hardErrorCount: 0 }, { caseId: "a", editDistance: 0.3, qaScore: 90, hardErrorCount: 0 }] };
  const candidate = { samples: [{ caseId: "c", editDistance: 0.2, qaScore: 90, hardErrorCount: 0 }, { caseId: "a", editDistance: 0.31, qaScore: 90, hardErrorCount: 0 }] };
  const evaluated = evaluateScreeningMetrics({ champion, candidate, focusIds: ["c", "a"] });
  assert.equal(evaluated.metrics.focus.cases, 2);
  assert.equal(evaluated.metrics.focus.improved, 1, "修好一个失败案例算一个改善");
  const other = { direction: "other", passed: true, score: evaluated.score + 10, metrics: { focus: { improved: 0 } } };
  const chosen = rankScreenedCandidates([{ direction: "targeted", passed: true, score: evaluated.score, metrics: evaluated.metrics }, other]);
  assert.equal(chosen.direction, "targeted", "同样通过快筛时优先选修好失败案例的候选");
});
