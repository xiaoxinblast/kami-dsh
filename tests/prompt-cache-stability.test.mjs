import test from "node:test";
import assert from "node:assert/strict";
import { consistencyMessages } from "../src/consistency-check.mjs";
import { inspectLayoutRules, translateWithReflection } from "../src/provider.mjs";
import { withRuntimeCall } from "../src/runtime-context.mjs";

/**
 * 前缀缓存（provider 端上下文缓存）稳定性回归。
 *
 * DeepSeek 等厂商只缓存「从第 0 个 token 开始逐字节相同」的前缀，命中价约为未命中的
 * 1/50。同一批任务里，逐段变化的内容一旦排在大段共享内容前面，后面整段共享内容
 * 每次都要按未命中重新计费。这些用例锁住三条约定：
 *   1. 换行规则核对：整批共享的资料正文在前，逐段 context 在最后；
 *   2. 翻译/校对：system 不随本条有无换行变化，换行指令放末条 user；
 *   3. 一致性核对：逐片的分片号排在共享证据之后，让各片共享证据前缀。
 */

const dialoguePack = (overrides = {}) => ({
  source: "朝だ。\n帰ろう。",
  sourceLanguage: "日语",
  targetLocale: "zh-CN",
  targetLanguage: "简体中文",
  contentType: "dialogue",
  contentTypeLabel: "对白",
  register: "口语",
  localeInstruction: "自然的简体中文。",
  ...overrides
});

test("换行规则核对：共享资料在前、逐段 context 在最后，跨段可复用前缀", async () => {
  const calls = [];
  const adapter = async (messages) => {
    calls.push(messages);
    return { content: JSON.stringify({ rules: [{ source: "排版规格.md", quote: "对白：每行最多 12 字。", maxChars: 12, counting: "characters" }], unresolved: "" }) };
  };
  const sources = [{ path: "排版规格.md", purpose: "reference", text: "对白：每行最多 12 字。" }];
  const run = (textId) => withRuntimeCall({ modelAdapter: adapter }, () => inspectLayoutRules(sources, { type: "dialogue", textId }, null));
  const first = await run("seg-1");
  const second = await run("seg-2");
  assert.equal(first[0].maxChars, 12);
  assert.deepEqual(second, first);
  assert.equal(calls.length, 2);
  const [a, b] = calls.map((messages) => messages.at(-1).content);
  assert.ok(a.startsWith('{"sources"'), "共享资料必须是 user 消息的第一个字段");
  assert.ok(a.indexOf('"context"') > a.indexOf("每行最多 12 字"), "逐段 context 必须排在资料正文之后");
  assert.equal(a.slice(0, a.indexOf('"context"')), b.slice(0, b.indexOf('"context"')), "两个句段的资料前缀应逐字节一致");
  assert.equal(calls[0][0].content, calls[1][0].content, "system 逐字节不变");
});

test("翻译与校对：system 不随本条有无换行变化，换行指令在末条 user", async () => {
  const calls = [];
  const adapter = async (messages) => {
    calls.push(messages);
    return { content: "译文" };
  };
  await withRuntimeCall({ modelAdapter: adapter }, () => translateWithReflection(dialoguePack(), { reflect: false }));
  await withRuntimeCall({ modelAdapter: adapter }, () => translateWithReflection(dialoguePack({ source: "おはよう。" }), { reflect: false }));
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0].content, calls[1][0].content, "有换行与无换行的段必须共用同一 system");
  assert.ok(!calls[0][0].content.includes("固定标记原样保序"), "换行指令不能放在 system 里");
  assert.match(calls[0].at(-1).content, /固定标记原样保序/u, "有换行的段要在末条 user 收到换行指令");
  assert.ok(!calls[1].at(-1).content.includes("固定标记原样保序"), "无换行的段不需要换行指令");
});

test("一致性核对：分片号排在共享证据之后，各片共享证据前缀", () => {
  const base = {
    filename: "sample.mqxliff",
    locale: "zh-CN",
    purpose: "ui",
    pairs: [{ id: "seg-1", source: "無効", translation: "关闭" }],
    evidence: {
      style: { name: "UI 风格", version: 3, instruction: "按钮用两字动词", rules: ["不要用「请」"] },
      terms: [{ source: "ナビマップ", target: "导览地图" }],
      tm: [{ source: "無効", target: "禁用", authority: "主 TM 人工条" }]
    }
  };
  const users = [0, 1].map((index) => consistencyMessages({ ...base, part: { index, total: 2 } }).find((message) => message.role === "user").content);
  assert.ok(users[0].indexOf("风格指南") < users[0].indexOf("这是整份文件的第 1 / 2 片"), "分片号必须排在共享证据之后");
  const cut = users[0].indexOf("这是整份文件的第 1 / 2 片");
  assert.equal(users[1].slice(0, cut), users[0].slice(0, cut), "两个分片应共享同一段证据前缀");
});
