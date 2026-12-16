import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "kami-ai-stage-reuse-"));
process.env.KAMI_DATA_DIR = dataDir;
delete process.env.KAMI_STORE;
delete process.env.KAMI_PROVIDER_DIRECTORY;

const { initializeStore, saveStyleEvidence, listStyleProfiles, rejectStyleProfile } = await import("../src/store.mjs");
const { distillUserProfileIfReady, runEvolutionReview } = await import("../src/evolution.mjs");
const { adjudicateConsistencyFindingsWithModel, resolveTermMemoryWithModel } = await import("../src/provider.mjs");
const { withRuntimeCall } = await import("../src/runtime-context.mjs");
await initializeStore();

const routeA = { provider: "test", model: "cache-model-a", reasoningEffort: "high" };
const routeB = { provider: "test", model: "cache-model-b", reasoningEffort: "high" };
const callIn = (modelAdapter, route, callback) => withRuntimeCall({ dataDirectory: dataDir, modelAdapter, modelRoute: route }, callback);

let evidenceSequence = 0;
async function seedAccepted(locale, projectId, count) {
  for (let index = 0; index < count; index += 1) {
    evidenceSequence += 1;
    await saveStyleEvidence({ locale, projectId, contentType: "general", domain: "general", source: `画像证据${evidenceSequence}`, target: `画像译文${evidenceSequence}`, provenance: "human-accept", status: "accepted" });
  }
}

test("画像草稿：相同人工证据不重复调用和建草稿，新证据、换模型、拒绝或强制重跑分别处理", async () => {
  const locale = "ja-JP", projectId = "reuse-profile";
  await seedAccepted(locale, projectId, 3);
  const calls = [];
  const adapter = async (messages, options) => {
    calls.push(options.requestLabel);
    return { content: JSON.stringify({ name: "复用画像", instructions: "保持自然口语。", examples: [{ type: "positive", source: "原文", target: "译文", reason: "自然" }] }) };
  };
  const first = await callIn(adapter, routeA, () => distillUserProfileIfReady(locale, { projectId }));
  assert.ok(first.profile?.id);
  assert.equal(first.profile.status, "draft");
  assert.deepEqual(calls, ["译者画像生成"]);
  const second = await callIn(adapter, routeA, () => distillUserProfileIfReady(locale, { projectId }));
  assert.equal(second.profile, null);
  assert.equal(second.reused, true);
  assert.equal(second.existingProfile.id, first.profile.id);
  assert.equal(second.existingProfile.status, "draft");
  assert.deepEqual(calls, ["译者画像生成"], "同一证据不能再次调用模型");
  let listed = (await listStyleProfiles(locale, null, { projectId })).userProfiles;
  assert.equal(listed.length, 1, "复用不能再堆一份相同草稿");

  const forced = await callIn(adapter, routeA, () => distillUserProfileIfReady(locale, { projectId, force: true }));
  assert.ok(forced.profile?.id && forced.profile.id !== first.profile.id);
  assert.deepEqual(calls, ["译者画像生成", "译者画像生成"]);

  await seedAccepted(locale, projectId, 1);
  const grown = await callIn(adapter, routeA, () => distillUserProfileIfReady(locale, { projectId }));
  assert.ok(grown.profile?.id && grown.profile.id !== forced.profile.id);
  assert.equal(calls.length, 3, "新的人工采纳证据必须重算");

  const otherModel = await callIn(adapter, routeB, () => distillUserProfileIfReady(locale, { projectId }));
  assert.ok(otherModel.profile?.id);
  assert.equal(calls.length, 4, "换模型不能沿用旧模型结果");

  await rejectStyleProfile(otherModel.profile.id);
  const before = (await listStyleProfiles(locale, null, { projectId })).userProfiles.length;
  const rejected = await callIn(adapter, routeB, () => distillUserProfileIfReady(locale, { projectId }));
  assert.equal(rejected.profile, null);
  assert.equal(rejected.reused, true);
  assert.equal(rejected.existingProfile.status, "inactive");
  assert.equal(calls.length, 4, "被拒绝的草稿不会在证据不变时自动换个编号再出现");
  assert.equal((await listStyleProfiles(locale, null, { projectId })).userProfiles.length, before);
});

test("演进复盘与画像一起按真实输入复用，强制重跑和证据增长都重新计算", async () => {
  const locale = "ja-JP", projectId = "reuse-review";
  await seedAccepted(locale, projectId, 3);
  const calls = [];
  const adapter = async (messages, options) => {
    calls.push(options.requestLabel);
    if (options.requestLabel === "演进复盘") return { content: JSON.stringify({ stylePatch: null, trend: [{ category: "风格", observation: "口语稳定", count: 2 }], reason: "输入未变" }) };
    return { content: JSON.stringify({ name: "复盘画像", instructions: "保持口吻一致。", examples: [] }) };
  };
  const options = { locale, contentType: "marketing", domain: "game", projectId, threshold: 99 };
  const first = await callIn(adapter, routeA, () => runEvolutionReview(options));
  assert.equal(first.reviewReused, false);
  assert.equal(first.review.reason, "输入未变");
  assert.ok(first.profile?.id);
  assert.deepEqual(calls, ["演进复盘", "译者画像生成"]);
  const second = await callIn(adapter, routeA, () => runEvolutionReview(options));
  assert.equal(second.reviewReused, true);
  assert.deepEqual(second.review, first.review);
  assert.equal(second.profile, null);
  assert.equal(second.profileReused.id, first.profile.id);
  assert.equal(calls.length, 2, "证据和已有规范没变时，复盘与画像都不再调用模型");

  const forced = await callIn(adapter, routeA, () => runEvolutionReview({ ...options, force: true }));
  assert.equal(forced.reviewReused, false);
  assert.ok(forced.profile?.id && forced.profile.id !== first.profile.id);
  assert.equal(calls.length, 4, "强制重跑要绕过结果复用");

  await seedAccepted(locale, projectId, 1);
  const grown = await callIn(adapter, routeA, () => runEvolutionReview(options));
  assert.ok(grown.review && grown.profile?.id);
  assert.equal(calls.length, 6, "新证据会同时使复盘和画像指纹变化");
});

test("一致性终审按问题复用：只改一条只重算那一条，漏答不缓存，强制重跑绕过缓存", async () => {
  const segments = [
    { id: "seg-1", source: "甲", translation: "译文一" },
    { id: "seg-2", source: "乙", translation: "译文二" },
    { id: "seg-3", source: "丙", translation: "译文三" }
  ];
  const findings = [
    { type: "semantic_drift", detail: "第一条待核对", suggestion: "保持", ids: ["seg-1"] },
    { type: "semantic_drift", detail: "第二条待核对", suggestion: "保持", ids: ["seg-2"] }
  ];
  let calls = 0, lastRequest = null;
  const adapter = async (messages) => {
    calls += 1;
    const text = messages.at(-1).content;
    lastRequest = JSON.parse(text.slice(text.indexOf("{")));
    return { content: JSON.stringify({ decisions: lastRequest.findings.map(item => ({ index: item.index, verdict: "keep", reason: `保留-${calls}` })) }) };
  };
  const first = await callIn(adapter, routeA, () => adjudicateConsistencyFindingsWithModel({ filename: "样本.txt", locale: "zh-CN", purpose: "dialogue", findings, segments }));
  assert.deepEqual(first.map(item => [item.index, item.verdict]), [[0, "keep"], [1, "keep"]]);
  assert.equal(calls, 1);
  const second = await callIn(adapter, routeA, () => adjudicateConsistencyFindingsWithModel({ filename: "样本.txt", locale: "zh-CN", purpose: "dialogue", findings, segments }));
  assert.deepEqual(second, first);
  assert.equal(calls, 1, "两条问题和相关段落都没变时不再问模型");

  const changedSegments = segments.map(segment => segment.id === "seg-2" ? { ...segment, translation: "译文二改写" } : segment);
  const partial = await callIn(adapter, routeA, () => adjudicateConsistencyFindingsWithModel({ filename: "样本.txt", locale: "zh-CN", purpose: "dialogue", findings, segments: changedSegments }));
  assert.equal(calls, 2);
  assert.equal(lastRequest.findings.length, 1, "只把未命中的那一条交给模型");
  assert.match(lastRequest.findings[0].segments[0].translation, /改写/u);
  assert.deepEqual(partial.map(item => item.index), [0, 1]);
  assert.equal(partial[0].reason, first[0].reason, "未变化的决定原样复用");
  assert.equal(partial[1].reason, "保留-2", "变化的那一条用新结果");

  const forced = await callIn(adapter, routeA, () => adjudicateConsistencyFindingsWithModel({ filename: "样本.txt", locale: "zh-CN", purpose: "dialogue", findings, segments: changedSegments, force: true }));
  assert.equal(calls, 3);
  assert.equal(lastRequest.findings.length, 2);
  assert.equal(forced.length, 2);

  let incompleteCalls = 0;
  const incompleteFindings = [
    { type: "semantic_drift", detail: "漏答测试甲", ids: ["seg-1"] },
    { type: "semantic_drift", detail: "漏答测试乙", ids: ["seg-3"] }
  ];
  const incompleteAdapter = async () => {
    incompleteCalls += 1;
    return { content: '{"decisions":[{"index":0,"verdict":"keep","reason":"只答第一条"}]}' };
  };
  const incompleteFirst = await callIn(incompleteAdapter, routeA, () => adjudicateConsistencyFindingsWithModel({ filename: "漏答.txt", locale: "zh-CN", purpose: "dialogue", findings: incompleteFindings, segments }));
  assert.equal(incompleteFirst.length, 1);
  await callIn(incompleteAdapter, routeA, () => adjudicateConsistencyFindingsWithModel({ filename: "漏答.txt", locale: "zh-CN", purpose: "dialogue", findings: incompleteFindings, segments }));
  assert.equal(incompleteCalls, 2, "只答了一部分的结果不能写入复用缓存");
});

test("术语–TM 对齐按输入和模型复用，完整否定可复用，漏答不缓存，强制或文本变化重算", async () => {
  const initial = [
    { id: "0", source: "設定", sourceText: "設定を保存する", targetText: "保存设置" },
    { id: "1", source: "倉庫", sourceText: "古い倉庫へ行く", targetText: "去旧仓库" }
  ];
  let calls = 0, lastItems = null;
  const adapter = async (messages) => {
    calls += 1;
    lastItems = JSON.parse(messages.at(-1).content);
    const targets = { "設定": "设置", "倉庫": "仓库" };
    return { content: JSON.stringify({ matches: lastItems.map(item => ({ id: item.id, found: true, target: targets[item.source], confidence: 0.96 })) }) };
  };
  const first = await callIn(adapter, routeA, () => resolveTermMemoryWithModel(initial));
  assert.deepEqual(first.map(item => [item.id, item.target]), [["0", "设置"], ["1", "仓库"]]);
  assert.equal(calls, 1);
  const second = await callIn(adapter, routeA, () => resolveTermMemoryWithModel(initial));
  assert.deepEqual(second, first);
  assert.equal(calls, 1, "相同术语、相同 TM 证据不该再次调用模型");
  const changed = initial.map(item => item.id === "1" ? { ...item, targetText: "新しい倉庫へ行く" } : item);
  await callIn(adapter, routeA, () => resolveTermMemoryWithModel(changed));
  assert.equal(calls, 2, "TM 原文变化后必须重算");
  await callIn(adapter, routeB, () => resolveTermMemoryWithModel(changed));
  assert.equal(calls, 3, "换模型后必须重算");
  await callIn(adapter, routeB, () => resolveTermMemoryWithModel(changed, { force: true }));
  assert.equal(calls, 4, "强制重跑绕过复用");

  let incompleteCalls = 0;
  const incompleteItems = [{ id: "0", source: "設定", sourceText: "設定を戻す", targetText: "恢复设置" }];
  const incompleteAdapter = async () => { incompleteCalls += 1; return { content: '{"matches":[]}' }; };
  await callIn(incompleteAdapter, routeA, () => resolveTermMemoryWithModel(incompleteItems));
  await callIn(incompleteAdapter, routeA, () => resolveTermMemoryWithModel(incompleteItems));
  assert.equal(incompleteCalls, 2, "模型漏答时不能把空数组固化下来");

  let negativeCalls = 0;
  const negativeItems = [{ id: "0", source: "設定", sourceText: "説明だけ", targetText: "只有说明" }];
  const negativeAdapter = async () => { negativeCalls += 1; return { content: '{"matches":[{"id":"0","found":false,"confidence":0}]}' }; };
  assert.deepEqual(await callIn(negativeAdapter, routeA, () => resolveTermMemoryWithModel(negativeItems)), []);
  assert.deepEqual(await callIn(negativeAdapter, routeA, () => resolveTermMemoryWithModel(negativeItems)), []);
  assert.equal(negativeCalls, 1, "模型明确回答找不到也是完整结论，可以复用");
});

test.after(() => { rmSync(dataDir, { recursive: true, force: true }); });
