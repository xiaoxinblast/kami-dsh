import test from "node:test";
import assert from "node:assert/strict";
import { matchTerms } from "../src/matcher.mjs";
import { createDefaultProjectSettings } from "../src/project-config.mjs";
import { runQa } from "../src/qa.mjs";

const NOW = new Date("2026-09-03T00:00:00.000Z");
const potentialQaSettings = createDefaultProjectSettings();
potentialQaSettings.qa.rules.term_potential.enabled = true;

function assets(terms) {
  return { locale: "ja-JP", revision: 1, terms: terms.map((term) => ({ status: "approved", enforcement: "required", ...term })) };
}

test("过期与未生效的术语不再参与匹配，当前有效术语只作语境参考", () => {
  const collection = assets([
    { id: "expired", source: "限定商店", target: "限定ショップ", validTo: "2026-08-01T00:00:00.000Z" },
    { id: "future", source: "新春活动", target: "新春イベント", validFrom: "2026-12-01T00:00:00.000Z" },
    { id: "live", source: "官方公告", target: "公式アナウンス" }
  ]);
  const matches = matchTerms("限定商店与新春活动的官方公告", collection, { now: NOW });
  assert.deepEqual(matches.map((item) => item.term.id), ["live"]);
  const issues = runQa({ source: "限定商店与新春活动的官方公告", translation: "内容", matches, locale: "ja-JP" });
  assert.equal(issues.filter((issue) => issue.type === "required_term").length, 0);
});

test("已废弃的术语版本不再生效", () => {
  const collection = assets([{ id: "old", source: "旧称", target: "旧名称", lifecycleStatus: "deprecated" }]);
  assert.equal(matchTerms("旧称仍在文中", collection, { now: NOW }).length, 0);
});

test("术语的适用平台与地区只作提示，不再把术语挡在匹配之外", () => {
  const collection = assets([
    { id: "ps-only", source: "会员", target: "メンバーシップ", platforms: ["playstation_store"] },
    { id: "anywhere", source: "礼包", target: "パック" }
  ]);
  const onPlaystation = matchTerms("会员礼包", collection, { platform: "playstation_store", now: NOW });
  assert.deepEqual(onPlaystation.map((item) => item.term.id).sort(), ["anywhere", "ps-only"]);

  // 平台不符的术语也作为参考发给 AI，只把适用范围写成提示，不再准入过滤。
  const onSteam = matchTerms("会员礼包", collection, { platform: "steam", now: NOW });
  assert.deepEqual(onSteam.map((item) => item.term.id).sort(), ["anywhere", "ps-only"], "平台不符的术语仍应作为参考发给 AI");
  assert.match(onSteam.find((item) => item.term.id === "ps-only").applicability, /平台 playstation_store/u);

  const unspecified = matchTerms("会员礼包", collection, { now: NOW });
  assert.equal(unspecified.length, 2, "调用方不传投放上下文时保持旧行为");
});

test("同一源词按术语库优先级取最高库，同优先级保留冲突", () => {
  const collection = assets([
    { id: "low", source: "会员", target: "会员", libraryPriority: 20 },
    { id: "high", source: "会员", target: "会员资格", libraryPriority: 5 }
  ]);
  const matches = matchTerms("会员", collection, { now: NOW });
  assert.deepEqual(matches.map((item) => item.term.id), ["high"]);
  const conflict = matchTerms("会员", assets([
    { id: "a", source: "会员", target: "会员 A", libraryPriority: 5 },
    { id: "b", source: "会员", target: "会员 B", libraryPriority: 5 }
  ]), { now: NOW });
  assert.deepEqual(conflict.map((item) => item.term.id).sort(), ["a", "b"]);
});

test("区分大小写的术语：大小写不一致只提示待确认，不算强制命中", () => {
  const collection = assets([{ id: "ios", source: "iOS", target: "iOS", caseSensitive: true, preserveOriginal: true }]);
  const exact = matchTerms("iOS 版本已上线", collection, { now: NOW });
  assert.equal(exact.length, 1);
  assert.equal(exact[0].mode, "exact");
  assert.equal(exact[0].caseSensitive, true);

  const wrongCase = matchTerms("ios 版本已上线", collection, { now: NOW });
  assert.equal(wrongCase.length, 1);
  assert.equal(wrongCase[0].mode, "fuzzy");
  assert.equal(wrongCase[0].caseMismatch, true);
  const issues = runQa({ source: "ios 版本已上线", translation: "iOS 版がリリースされました。", matches: wrongCase, locale: "ja-JP", projectSettings: potentialQaSettings });
  assert.equal(issues.some((issue) => issue.type === "term_case_mismatch"), false, "译文已用正确形态时不再提示");

  const stillWrong = runQa({ source: "ios 版本已上线", translation: "ios 版がリリースされました。", matches: wrongCase, locale: "ja-JP", projectSettings: potentialQaSettings });
  assert.equal(stillWrong.some((issue) => issue.type === "term_case_mismatch"), true);
});

test("精确命中的项目术语未采用登记译法给出参考提示，不再硬报错", () => {
  const collection = assets([{ id: "brand", source: "Kami", target: "カミ", preserveOriginal: true }]);
  const matches = matchTerms("欢迎来到 Kami 世界", collection, { now: NOW });
  assert.equal(matches.length, 1);

  const translated = runQa({ source: "欢迎来到 Kami 世界", translation: "カミの世界へようこそ。", matches, locale: "ja-JP" });
  assert.equal(translated.some((issue) => issue.type === "preserved_term"), false, "术语统一按登记译法检查，不再单独硬性要求保留原文");
  assert.equal(translated.some((issue) => issue.type === "term_not_applied" && issue.severity === "warning"), true, "未采用登记译法应给出参考提示");

  const preserved = runQa({ source: "欢迎来到 Kami 世界", translation: "Kami の世界へようこそ。", matches, locale: "ja-JP" });
  assert.equal(preserved.some((issue) => issue.type === "term_not_applied"), false);
});

test("禁用译法按术语自己的大小写口径判定", () => {
  const collection = assets([{ id: "case", source: "标题", target: "タイトル", caseSensitive: true, forbidden: ["TITLE"] }]);
  const matches = matchTerms("标题文本", collection, { now: NOW });
  const hit = runQa({ source: "标题文本", translation: "TITLE テキスト", matches, locale: "ja-JP" });
  assert.equal(hit.some((issue) => issue.type === "forbidden_term"), true);
  const miss = runQa({ source: "标题文本", translation: "title テキスト", matches, locale: "ja-JP" });
  assert.equal(miss.some((issue) => issue.type === "forbidden_term"), false, "区分大小写时小写形态不算命中禁用译法");
});
