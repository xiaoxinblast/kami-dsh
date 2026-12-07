import test from "node:test";
import assert from "node:assert/strict";
import {
  binomialExactTwoSided,
  clusterBootstrapDelta,
  createRandom,
  groupPairedCases,
  minimumDetectableEffect,
  nonInferiority,
  pairedBinaryTable,
  pairedWinRate
} from "../src/evaluation-stats.mjs";

const sample = (caseId, values = {}, repetition = 0) => ({
  caseId: `${caseId}#r${repetition + 1}`,
  sourceCaseId: caseId,
  repetition,
  ...values
});

test("McNemar 精确检验只使用不一致对，双侧 p 值与二项分布一致", () => {
  assert.equal(binomialExactTwoSided(0, 0), 1);
  assert.equal(Number(binomialExactTwoSided(5, 6).toFixed(5)), 0.21875);
  assert.equal(Number(binomialExactTwoSided(1, 6).toFixed(5)), 0.21875);
  assert.equal(Number(binomialExactTwoSided(10, 10).toFixed(5)), 0.00195);
  assert.equal(Number(binomialExactTwoSided(0, 10).toFixed(5)), 0.00195);
});

test("配对样本按 case 聚类，去掉 #rN 后缀并只保留双方都有的 case", () => {
  const champion = [sample("a", {}, 0), sample("a", {}, 1), sample("b", {}, 0), sample("only-champion", {}, 0)];
  const challenger = [sample("a", {}, 1), sample("a", {}, 0), sample("b", {}, 1), sample("only-challenger", {}, 0)];
  const cases = groupPairedCases(champion, challenger);
  assert.deepEqual(cases.map((entry) => entry.key).sort(), ["a", "b"]);
  assert.equal(cases.find((entry) => entry.key === "a").champion.length, 2);
  assert.equal(cases.find((entry) => entry.key === "a").challenger.length, 2);
});

test("按 case 聚类的配对 bootstrap 可复现，并对同一 case 的重复采样先取均值", () => {
  const cases = [0, 1, 2, 3].map((index) => ({
    key: `case-${index}`,
    champion: [sample(`case-${index}`, { humanEditDistance: 0.3 + index * 0.05 }, 0), sample(`case-${index}`, { humanEditDistance: 0.5 + index * 0.05 }, 1)],
    challenger: [sample(`case-${index}`, { humanEditDistance: 0.2 }, 0), sample(`case-${index}`, { humanEditDistance: 0.2 }, 1)]
  }));
  const first = clusterBootstrapDelta(cases, (item) => item.humanEditDistance, { repetitions: 2000, seed: 7 });
  const second = clusterBootstrapDelta(cases, (item) => item.humanEditDistance, { repetitions: 2000, seed: 7 });
  assert.deepEqual(first, second, "同一 seed 的重采样必须一致");
  assert.equal(first.cases, 4);
  assert.ok(first.observed < 0, "候选编辑距离整体更小");
  assert.ok(first.low <= first.observed && first.observed <= first.high);
  assert.ok(first.standardError >= 0);
  assert.equal(clusterBootstrapDelta([], () => 1), null);
});

test("配对胜率按 case 计，平局不计入分母", () => {
  const cases = [
    { key: "a", champion: [sample("a", { humanEditDistance: 0.4 })], challenger: [sample("a", { humanEditDistance: 0.2 })] },
    { key: "b", champion: [sample("b", { humanEditDistance: 0.4 })], challenger: [sample("b", { humanEditDistance: 0.2 })] },
    { key: "c", champion: [sample("c", { humanEditDistance: 0.4 })], challenger: [sample("c", { humanEditDistance: 0.5 })] },
    { key: "d", champion: [sample("d", { humanEditDistance: 0.4 })], challenger: [sample("d", { humanEditDistance: 0.4 })] }
  ];
  const result = pairedWinRate(cases, (item) => item.humanEditDistance);
  assert.equal(result.challengerWins, 2);
  assert.equal(result.championWins, 1);
  assert.equal(result.ties, 1);
  assert.ok(Math.abs(result.winRate - 2 / 3) < 1e-6);
  assert.equal(result.pValue, 1);
});

test("二元指标的 2×2 表与 p 值", () => {
  const cases = [
    { key: "a", champion: [sample("a", { hardErrorCount: 1 })], challenger: [sample("a", { hardErrorCount: 0 })] },
    { key: "b", champion: [sample("b", { hardErrorCount: 0 })], challenger: [sample("b", { hardErrorCount: 1 })] },
    { key: "c", champion: [sample("c", { hardErrorCount: 0 })], challenger: [sample("c", { hardErrorCount: 0 })] }
  ];
  const table = pairedBinaryTable(cases, (item) => Number(item.hardErrorCount) > 0);
  assert.equal(table.championOnly, 1);
  assert.equal(table.challengerOnly, 1);
  assert.equal(table.discordant, 2);
  assert.equal(table.pValue, 1);
});

test("非劣性只看区间端点：更高更好时看下界，更低更好时看上界", () => {
  const higher = nonInferiority({ low: -1.5, high: 0.5 }, { margin: 2, higherIsBetter: true });
  assert.equal(higher.passed, true);
  assert.match(higher.detail, /下界 ≥ −2/);
  assert.equal(nonInferiority({ low: -2.5, high: 0.5 }, { margin: 2, higherIsBetter: true }).passed, false);
  const lower = nonInferiority({ low: 0.002, high: 0.055 }, { margin: 0.01, higherIsBetter: false });
  assert.equal(lower.passed, false, "编辑距离上界 0.055 超过 0.01 的容差");
  assert.equal(nonInferiority({ low: -0.001, high: 0.008 }, { margin: 0.01, higherIsBetter: false }).passed, true);
});

test("最小可检测效应由配对标准误估算，缺少标准误返回 null", () => {
  const mde = minimumDetectableEffect(1);
  assert.ok(mde > 2.7 && mde < 2.9, `1 个标准误约对应 2.8 的 MDE，实际 ${mde}`);
  assert.equal(minimumDetectableEffect(null), null);
  assert.equal(minimumDetectableEffect(undefined), null);
});

test("固定 seed 的随机源可复现", () => {
  const first = createRandom(99), second = createRandom(99);
  const left = Array.from({ length: 5 }, () => first());
  const right = Array.from({ length: 5 }, () => second());
  assert.deepEqual(left, right);
});
