import test from "node:test";
import assert from "node:assert/strict";
import { alignSurveyToHumanFinal, decideTermWrite, findRegisteredTermConflicts, normalizeSurveyTerms, parseTermAlign, pendingCandidateFromRegisteredConflict, pendingCandidateFromUnresolved, pendingReason, surveyPairs, termRepairQaFailureReason } from "../src/term-survey.mjs";

/**
 * 翻译期术语普查 + 回填确认。核心安全边界：模型只负责"哪个词像术语"，
 * 译法必须由人工终稿确认；不满足条件的只能进待审核，不能自动写库。
 */
const existingTerms = [{ id: "term-1", source: "星葬の玉座", target: "星葬王座", forbidden: ["星葬宝座"] }];

test("普查结果只保留像术语的条目，并且跳过库里已有的源词", () => {
  const terms = normalizeSurveyTerms([
    { source: "崩兆の片", suggestedTarget: "崩兆之隅", reason: "地名", confidence: 0.92 },
    { source: "星葬の玉座", suggestedTarget: "星葬王座", reason: "已在库", confidence: 0.9 },
    { source: "崩兆の片", suggestedTarget: "崩兆碎片", reason: "重复", confidence: 0.5 },
    { source: "", suggestedTarget: "空" },
    { source: "あ".repeat(41), suggestedTarget: "过长源词", confidence: 0.9 }
  ], { existingTerms });
  assert.equal(terms.length, 1);
  assert.equal(terms[0].source, "崩兆の片");
  assert.equal(terms[0].suggestedTarget, "崩兆之隅");
});

test("回填时用人工终稿核对：逐字保留→confirmed，被改掉→unresolved，原文没出现→丢弃", () => {
  const pairs = [{
    id: "seg-1",
    source: "崩兆の片 へ向かう。PRIVACY & DATA を確認。",
    machineTranslation: "前往崩兆碎片。确认隐私与数据。",
    humanFinal: "前往崩兆之隅。确认 PRIVACY & DATA。"
  }];
  const aligned = alignSurveyToHumanFinal({
    terms: [
      { source: "崩兆の片", suggestedTarget: "崩兆碎片", confidence: 0.8 },
      { source: "PRIVACY & DATA", suggestedTarget: "PRIVACY & DATA", confidence: 0.95 },
      { source: "存在しない語", suggestedTarget: "不存在的词", confidence: 0.9 }
    ],
    pairs
  });
  assert.deepEqual(aligned.noEvidence.map((item) => item.source), ["存在しない語"]);
  assert.deepEqual(aligned.confirmed.map((item) => item.source), ["PRIVACY & DATA"]);
  assert.equal(aligned.confirmed[0].verbatim, true);
  assert.deepEqual(aligned.unresolved.map((item) => item.source), ["崩兆の片"]);
  assert.equal(aligned.unresolved[0].humanFinal, "前往崩兆之隅。确认 PRIVACY & DATA。");
  assert.equal(aligned.unresolved[0].verbatim, false);
});

test("只有“库里没有 + 终稿逐字保留 + 形态合规”才自动入库", () => {
  const base = { source: "崩兆の片", target: "崩兆之隅", proposalAction: "create_term", verbatim: true };
  assert.equal(decideTermWrite(base, { existingTerms }).auto, true);

  const inferred = decideTermWrite({ ...base, verbatim: false }, { existingTerms });
  assert.equal(inferred.auto, false);
  assert.match(inferred.reason, /尚未核实|置信度不足/u);

  const conflict = decideTermWrite({ ...base, proposalAction: "resolve_conflict" }, { existingTerms });
  assert.equal(conflict.auto, false);
  assert.match(conflict.reason, /冲突/u);

  const disabled = decideTermWrite(base, { existingTerms, autoWriteEnabled: false });
  assert.equal(disabled.auto, false);
  assert.match(disabled.reason, /自动入库已关闭/u);

  const blocked = decideTermWrite({ source: "星葬の玉座", target: "星葬宝座", proposalAction: "create_term", verbatim: true }, { existingTerms });
  assert.equal(blocked.auto, false);
  assert.match(blocked.reason, /禁用译法/u);

  const tooLong = decideTermWrite({ ...base, target: "很".repeat(61) }, { existingTerms });
  assert.equal(tooLong.auto, false);
  assert.match(tooLong.reason, /长度上限/u);
});

test("待审候选把入库判定与模型依据一起写清", () => {
  const reason = pendingReason({ reason: "地名，全篇一致" }, { reason: "人工终稿改动了 AI 建议的译法，需要人工确认" });
  assert.match(reason, /人工终稿改动了 AI 建议的译法/u);
  assert.match(reason, /模型依据：地名/u);
});

test("人工纠正译法可凭终稿证据入库，低置信、编造与多处冲突不能自动写入", () => {
  const original = { source: "星屑結晶", suggestedTarget: "星尘结晶", segmentSource: "星屑結晶を使います。", humanFinal: "使用星屑晶石。" };
  const parsed = parseTermAlign(JSON.stringify({ matches: [{ source: original.source, found: true, target: "星屑晶石", confidence: 0.99 }] }), { items: [original] });
  assert.equal(parsed.matches.length, 1);
  const candidate = parsed.matches[0];
  assert.equal(candidate.humanFinalVerified, true);
  assert.equal(decideTermWrite({ ...candidate, proposalAction: "create_term" }).auto, true);
  assert.equal(decideTermWrite({ ...candidate, confidence: 0.4 }).auto, false);
  assert.equal(parseTermAlign('{"matches":[{"source":"星屑結晶","found":true,"target":"凭空译法","confidence":1}]}', { items: [original] }).matches.length, 0);
  const conflict = parseTermAlign('{"matches":[{"source":"星屑結晶","found":true,"target":"星屑晶石","confidence":1},{"source":"星屑結晶","found":true,"target":"晶石","confidence":1}]}', { items: [original] });
  assert.equal(conflict.matches.length, 0);
  const mixed = alignSurveyToHumanFinal({ terms: [{ source: "星屑結晶", suggestedTarget: "星尘结晶" }], pairs: [{ source: original.segmentSource, humanFinal: original.humanFinal }, { source: original.segmentSource, humanFinal: "使用星尘结晶。" }] });
  assert.equal(mixed.confirmed.length, 0);
  assert.equal(mixed.unresolved.length, 1);
});

test("普查只取已选中且有译文的句段", () => {
  const pairs = surveyPairs([
    { id: "seg-1", source: "原文", translation: "译文", selected: true },
    { id: "seg-2", source: "原文2", translation: "", selected: true },
    { id: "seg-3", source: "原文3", translation: "译文3", selected: false }
  ]);
  assert.deepEqual(pairs, [{ id: "seg-1", source: "原文", translation: "译文" }]);
});

test("人工改掉译法又没解析出来时，转成待审核候选而不是丢弃", () => {
  const record = pendingCandidateFromUnresolved({
    source: "崩兆の片",
    suggestedTarget: "崩兆碎片",
    confidence: 0.7,
    segmentSource: "崩兆の片 へ向かう。",
    humanFinal: "前往崩兆之隅。"
  }, { locale: "zh-CN", contentType: "general", domain: "game", project: "p-1", batchId: "b-1", filename: "review.xlsx" });
  assert.equal(record.decision, "review");
  assert.equal(record.candidateOrigin, "term-survey:needs-review");
  assert.equal(record.target, "崩兆碎片", "先放 AI 原建议，审核页可以直接改");
  assert.match(record.reasons[0], /人工终稿改动了 AI 建议的译法/u);
  assert.equal(record.evidence.targetExcerpt, "前往崩兆之隅。", "证据要带上人工终稿片段，方便核对");
  assert.equal(record.locale, "zh-CN");
  assert.equal(pendingCandidateFromUnresolved({ source: "", suggestedTarget: "x" }, { locale: "zh-CN" }), null);
});

test("术语修订的 QA 未通过要带上具体原因", () => {
  assert.match(termRepairQaFailureReason({ aiQa: { used: false, fallbackReason: "请求超时" } }), /模型 QA 未执行：请求超时；已保留原译文/u);
  assert.match(termRepairQaFailureReason({ aiQa: { used: true, status: "review", score: 72 }, issues: [{ message: "数字 15% 丢失" }, { message: "语气过强" }] }),
    /模型 QA 未通过（72 分）：数字 15% 丢失；语气过强；已保留原译文/u);
  assert.match(termRepairQaFailureReason({ aiQa: { used: true, status: "review" } }), /状态：review/u);
});

test("正式库已登记的术语被人工终稿改译时，回填能发现差异", () => {
  const terms = [
    { source: "スキルコア", target: "技能核心" },
    { source: "ヤマスキー絶壁", target: "亚马斯基峭壁" },
    { source: "PRIVACY & DATA", target: "隐私与数据", preserveOriginal: true }
  ];
  const pairs = [
    { id: "seg-1", source: "スキルコアを解放する", machineTranslation: "解锁技能核心", humanFinal: "解放技能晶核" },
    { id: "seg-2", source: "ヤマスキー絶壁へ", machineTranslation: "前往亚马斯基峭壁", humanFinal: "前往亚马斯基峭壁" },
    { id: "seg-3", source: "PRIVACY & DATA を確認", machineTranslation: "确认隐私与数据", humanFinal: "确认隐私与数据" }
  ];
  const conflicts = findRegisteredTermConflicts({ terms, pairs });
  assert.deepEqual(conflicts.map((item) => item.source), ["スキルコア", "PRIVACY & DATA"]);
  assert.equal(conflicts[0].libraryTarget, "技能核心", "冲突要带库中译法，待审页才能对照");
  assert.equal(conflicts[0].count, 1);
  assert.equal(conflicts[0].segments[0].humanFinal, "解放技能晶核", "证据要带人工终稿片段");
  assert.equal(conflicts[1].preserveOriginal, true, "要求原文照抄的术语没照抄也要报出来");
});

test("已登记术语检测：终稿采用库中译法不报冲突，别名命中不误报", () => {
  const terms = [{ source: "スキルコア", target: "技能核心", aliases: ["コア"] }];
  assert.deepEqual(findRegisteredTermConflicts({ terms, pairs: [{ id: "seg-1", source: "スキルコアを解放", humanFinal: "解放技能核心" }] }), []);
  // 正名没在原文里出现、只命中别名的段落不生成冲突：无法用正名复核终稿原文。
  assert.deepEqual(findRegisteredTermConflicts({ terms, pairs: [{ id: "seg-2", source: "コアを起動", humanFinal: "启动晶核" }] }), []);
  // 同一个源词有多条版本时，终稿采用任一登记译法都算一致。
  const multi = [{ source: "スキルコア", target: "技能核心" }, { source: "スキルコア", target: "技能晶核" }];
  assert.deepEqual(findRegisteredTermConflicts({ terms: multi, pairs: [{ id: "seg-4", source: "スキルコアを解放", humanFinal: "解放技能晶核" }] }), []);
  const conflicts = findRegisteredTermConflicts({ terms, pairs: [{ id: "seg-3", source: "スキルコアを解放", humanFinal: "解放技能晶核" }] });
  assert.equal(findRegisteredTermConflicts({ terms, pairs: [{ id: "seg-3", source: "スキルコアを解放", humanFinal: "解放技能晶核" }], skipSources: ["スキルコア"] }).length, 0, "已由翻译期普查处理的词不重复报");
  assert.equal(conflicts.length, 1);
});

test("已登记术语检测：同源多版本用了第三个写法时带全部库中译法", () => {
  const terms = [{ source: "スキルコア", target: "技能核心" }, { source: "スキルコア", target: "技能晶核" }];
  const [conflict] = findRegisteredTermConflicts({ terms, pairs: [{ id: "seg-5", source: "スキルコアを解放", humanFinal: "解放技能之核" }] });
  assert.equal(conflict.source, "スキルコア");
  assert.deepEqual(conflict.libraryTargets, ["技能核心", "技能晶核"]);
  assert.equal(conflict.libraryTarget, "技能核心", "主展示用第一条登记译法");
});

test("已登记术语冲突定位不到终稿写法时，转成待审候选而不是自动改库", () => {
  const record = pendingCandidateFromRegisteredConflict({
    source: "スキルコア", libraryTarget: "技能核心",
    segmentSource: "スキルコアを解放する", humanFinal: "解放技能晶核",
    reason: "正式术语库登记为「技能核心」，人工终稿未采用且未能定位终稿实际写法，请核对"
  }, { locale: "zh-CN", contentType: "general", domain: "game", project: "p-1", batchId: "b-1", filename: "review.xliff" });
  assert.equal(record.target, "技能核心", "先保留库中译法，用户确认后再改");
  assert.equal(record.proposalAction, "needs_review");
  assert.equal(record.candidateOrigin, "term-survey:registered-conflict");
  assert.match(record.reason, /正式术语库登记为「技能核心」/u);
  assert.equal(record.evidence.type, "registered_term_differs");
  assert.equal(record.evidence.targetExcerpt, "解放技能晶核");
  assert.equal(pendingCandidateFromRegisteredConflict({ source: "", libraryTarget: "技能核心" }, { locale: "zh-CN" }), null);
});
