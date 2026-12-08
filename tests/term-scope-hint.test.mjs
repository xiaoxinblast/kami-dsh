import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { matchTerms } from "../src/matcher.mjs";
import { buildContextPack } from "../src/context-pack.mjs";
import { filterEffectiveTerms } from "../src/asset-governance.mjs";

function term(overrides = {}) {
  return {
    id: "term-1",
    source: "次へ",
    target: "下一步",
    status: "approved",
    assetTier: "formal",
    lifecycleStatus: "active",
    version: 1,
    contentTypes: ["ui"],
    domains: ["general"],
    contentTags: ["button_label"],
    enforcement: "preferred",
    ...overrides
  };
}

function assets(terms) {
  return { locale: "zh-CN", terms };
}

test("术语的内容语体范围只作提示：不在当前语体也参与匹配并带适用范围文本", () => {
  const matches = matchTerms("次へを押してください。", assets([term()]), { contentType: "dialogue", domain: "game" });
  const hit = matches.find((item) => item.term?.source === "次へ");
  assert.ok(hit, "跨语体术语仍应发给 AI 参考");
  assert.equal(hit.scopeMismatch, true);
  assert.match(hit.applicability, /语体 ui/u);
  assert.match(hit.applicability, /用途 button_label/u);
});

test("术语的渠道/平台/地区范围不再准入过滤，只保留语言与项目边界", () => {
  const scoped = term({ channels: ["pc"], regions: ["jp"] });
  const filtered = filterEffectiveTerms([scoped], { locale: "zh-CN", project: "p1", channel: "mobile", region: "cn" }, { ignorePlacementScope: true });
  assert.equal(filtered.length, 1, "渠道/地区不匹配不应把术语挡在模型之外");
  const hard = filterEffectiveTerms([scoped], { locale: "zh-CN", project: "p1", channel: "mobile" });
  assert.equal(hard.length, 0, "其他资产仍按原有治理口径过滤");
});

test("术语提示把适用范围写成参考文本，而不是硬性限制", () => {
  const matches = matchTerms("次へを押してください。", assets([term()]), { contentType: "dialogue", domain: "game" });
  const pack = buildContextPack({
    source: "次へを押してください。",
    locale: "zh-CN",
    classification: { contentType: "dialogue", contentTags: [] },
    matches,
    domain: "game"
  });
  const preferred = (pack.preferredTerms || []).find((item) => item.source === "次へ");
  assert.ok(preferred, "术语应进入参考术语列表");
  assert.equal(preferred.applicability, "语体 ui；用途 button_label");
  assert.match(preferred.note, /请优先采用该登记译法/u);
  assert.match(preferred.note, /只是注释，不是硬性限制/u);
  assert.doesNotMatch(preferred.note, /不得强制采用/u);
});

test("翻译提示明确参考资料中的译文优先级低于术语库和记忆库", async () => {
  const [provider, contextPack] = await Promise.all([
    readFile(new URL("../src/provider.mjs", import.meta.url), "utf8"),
    readFile(new URL("../src/context-pack.mjs", import.meta.url), "utf8")
  ]);
  assert.match(provider, /参考资料（reference 文件）中的译文只是临时参考，优先级低于术语库和记忆库/u);
  assert.match(provider, /不得把参考资料里的任何译文当作权威术语或译文/u);
  assert.match(provider, /参考资料中的译文只作临时参考，优先级低于术语库和记忆库/u);
  assert.match(provider, /该行已有参考译文（仅供语义参考，优先级低于术语库和记忆库/u);
  assert.match(contextPack, /术语适用范围/u);
});
