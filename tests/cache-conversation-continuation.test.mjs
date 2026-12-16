import test from "node:test";
import assert from "node:assert/strict";
import { contextPackText, evaluateAutoQaWithModel, evaluateTranslationWithModel, reviseTranslationWithQa, translateMicroBatchWithModel, translateWithReflection } from "../src/provider.mjs";
import { withRuntimeCall } from "../src/runtime-context.mjs";

const route = { provider: "test", model: "same-model", reasoningEffort: "high" };
const entries = ["a", "b"].map(id => ({ id, contextPack: { source: `原文${id}`, sourceLanguage: "日语", targetLanguage: "简体中文", targetLocale: "zh-CN", contentType: "dialogue", localeInstruction: "自然的简体中文。" } }));

test("同批翻译后，校对原样续接翻译对话，只在末尾追加要求与提示", async () => {
  const calls = [], raw = JSON.stringify({ translations: entries.map(entry => ({ id: entry.id, translation: `初稿${entry.id}` })) });
  const proof = JSON.stringify({ translations: entries.map(entry => ({ id: entry.id, translation: `校稿${entry.id}` })) });
  const modelAdapter = async (messages, options) => {
    calls.push({ messages: structuredClone(messages), options });
    return { content: calls.length === 1 ? raw : proof };
  };
  const referenceSession = { toolRunner: null };
  await withRuntimeCall({ modelAdapter, modelRoute: route }, async () => {
    const first = await translateMicroBatchWithModel(entries, { referenceSession, routePlan: { modelRole: "main" } });
    assert.deepEqual(first.map(item => item.translation), ["初稿a", "初稿b"]);
    const proofEntries = entries.map(entry => ({ ...entry, translation: `初稿${entry.id}`, hints: entry.id === "a" ? ["保留占位符"] : [] }));
    const second = await translateMicroBatchWithModel(proofEntries, { referenceSession, routePlan: { modelRole: "main" }, part: "proofread" });
    assert.deepEqual(second.map(item => item.translation), ["校稿a", "校稿b"]);
  });
  assert.equal(calls.length, 2);
  const [first, second] = calls;
  assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages, "上一轮输入必须原样保留");
  assert.deepEqual(second.messages[first.messages.length], { role: "assistant", content: raw }, "上一轮正常回答本身也是续接历史");
  assert.equal(second.messages.length, first.messages.length + 2);
  assert.equal(second.messages.at(-1).role, "user");
  assert.match(second.messages.at(-1).content, /条目 ID：a/u);
  assert.match(second.messages.at(-1).content, /保留占位符/u);
  assert.match(second.messages.at(-1).content, /不要因为它是你刚才的回答就放宽标准/u);
  assert.equal(second.options.tools, first.options.tools);
  assert.equal(second.options.route.model, first.options.route.model);
  assert.equal(referenceSession.microBatchTurn, undefined);
});

test("换模型或换工具声明时不续接旧对话，退回独立校对", async () => {
  for (const change of ["route", "tools"]) {
    const calls = [];
    const modelAdapter = async (messages, options) => {
      calls.push({ messages: structuredClone(messages), options });
      return { content: JSON.stringify({ translations: entries.map(entry => ({ id: entry.id, translation: calls.length === 1 ? `初稿${entry.id}` : `独立校稿${entry.id}` })) }) };
    };
    const referenceSession = { toolRunner: null };
    await withRuntimeCall({ modelAdapter, modelRoute: route }, () => translateMicroBatchWithModel(entries, { referenceSession, routePlan: { modelRole: "main" } }));
    if (change === "tools") {
      referenceSession.toolRunner = {
        tools: [{ type: "function", function: { name: "read", description: "读原件", parameters: { type: "object", properties: {} } } }],
        maxRounds: 0, assertReady() {}, execute: async () => ({ text: "证据" }), dispose: async () => {}
      };
    }
    const nextRoute = change === "route" ? { ...route, model: "other-model" } : route;
    const proof = entries.map(entry => ({ ...entry, translation: `初稿${entry.id}` }));
    await withRuntimeCall({ modelAdapter, modelRoute: nextRoute }, () => translateMicroBatchWithModel(proof, { referenceSession, routePlan: { modelRole: "main" }, part: "proofread" }));
    assert.equal(calls.length, 2);
    assert.equal(calls[1].messages.some(message => message.role === "assistant"), false, `${change} 变化后不能续接旧回答`);
    assert.match(calls[1].messages.at(-1).content, /模型校对/u);
    if (change === "tools") assert.ok(calls[1].options.tools?.length);
  }
});

test("初译补救保留工具声明；模型只回工具调用时才用无工具请求兜底", async () => {
  const calls = [];
  const tools = [{ type: "function", function: { name: "read", description: "读原件", parameters: { type: "object", properties: {} } } }];
  const toolRunner = { tools, maxRounds: 0, assertReady() {}, execute: async () => ({ text: "证据" }), dispose: async () => {} };
  const pack = { source: "朝だ。", targetLanguage: "简体中文", targetLocale: "zh-CN", contentType: "dialogue" };
  const modelAdapter = async (messages, options) => {
    calls.push({ messages, options });
    if (calls.length === 1) return { content: "", toolCalls: [] };
    if (calls.length === 2) return { content: "早上好。" };
    return { toolCalls: [{ id: "must-not-run", function: { name: "read", arguments: "{}" } }] };
  };
  await withRuntimeCall({ modelAdapter, modelRoute: route }, async () => {
    const result = await translateWithReflection(pack, { reflect: false, toolRunner });
    assert.equal(result.translation, "早上好。");
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].options.tools, tools);
  assert.deepEqual(calls[1].options.tools, tools, "补救请求不能删掉同一份工具声明");
  assert.equal(calls[1].options.requestLabel, "翻译（空译文重试）");
});

test("初译补救时模型仍只回工具调用，才另起无工具兜底", async () => {
  const calls = [];
  const tools = [{ type: "function", function: { name: "read", description: "读原件", parameters: { type: "object", properties: {} } } }];
  const toolRunner = { tools, maxRounds: 0, assertReady() {}, execute: async () => ({ text: "证据" }), dispose: async () => {} };
  const pack = { source: "朝だ。", targetLanguage: "简体中文", targetLocale: "zh-CN", contentType: "dialogue" };
  const modelAdapter = async (messages, options) => {
    calls.push({ messages, options });
    if (calls.length === 1) return { content: "", toolCalls: [] };
    if (calls.length === 2) return { toolCalls: [{ id: "again", function: { name: "read", arguments: "{}" } }] };
    return { content: "兜底译文" };
  };
  const result = await withRuntimeCall({ modelAdapter, modelRoute: route }, () => translateWithReflection(pack, { reflect: false, toolRunner }));
  assert.equal(result.translation, "兜底译文");
  assert.deepEqual(calls.map(call => call.options.requestLabel), ["翻译", "翻译（空译文重试）", "翻译（无工具兜底）"]);
  assert.deepEqual(calls[1].options.tools, tools);
  assert.equal(calls[2].options.tools, undefined);
});

test("工具轮次耗尽后的 QA 收尾保留声明，只在仍不回答时降级", async () => {
  const calls = [];
  const tools = [{ type: "function", function: { name: "read", description: "读原件", parameters: { type: "object", properties: {} } } }];
  const runner = { tools, maxRounds: 0, assertReady() {}, execute: async () => ({ text: "证据" }), dispose: async () => {} };
  const pack = { source: "原文", targetLanguage: "简体中文", targetLocale: "zh-CN", contentType: "general", domain: "game" };
  const modelAdapter = async (messages, options) => {
    calls.push({ messages, options });
    if (options.tools?.length) return { toolCalls: [{ id: `tool-${calls.length}`, function: { name: "read", arguments: "{}" } }] };
    return { content: '{"issues":[]}' };
  };
  const issues = await withRuntimeCall({ modelAdapter, modelRoute: route }, () => evaluateTranslationWithModel({ contextPack: pack, translation: "译文", toolRunner: runner }));
  assert.deepEqual(issues, []);
  assert.equal(calls.length, 3);
  for (const call of calls.slice(0, 2)) assert.deepEqual(call.options.tools, tools);
  assert.equal(calls.slice(0, 2).every(call => call.messages.at(-1).role === "tool" || call.messages.at(-1).role === "user"), true);
  assert.equal(calls.at(-1).options.tools, undefined);
  assert.equal(calls.at(-1).options.requestLabel, "AIQA");
});

test("自动审校与 AIQA/修订把共用规范放在逐条内容之前，历史反例只出现一次", async () => {
  const prompts = [];
  const modelAdapter = async (messages, options) => {
    prompts.push({ messages, options });
    if (options.requestLabel === "AIQA") return { content: '{"issues":[]}' };
    if (options.requestLabel === "AIQA 修订") return { content: "修订译文" };
    return { content: '{"issues":[]}' };
  };
  const shared = { instruction: "共用风格规则", version: 2, name: "统一风格", rules: ["一"], examples: ["共用风格示例"] };
  const common = { targetLanguage: "简体中文", targetLocale: "zh-CN", contentType: "dialogue", domain: "game", styleProfile: shared, userProfile: { version: 1, instruction: "共用人工指南", examples: ["共用指南示例"] }, localeInstruction: "自然的简体中文。" };
  const evidence = { styleProfile: shared, references: [{ source: "甲", target: "共用批准译例" }], qaCases: [{ source: "乙", target: "共用样本反例" }], evidence: [{ text: "共用参考资料" }] };
  await withRuntimeCall({ modelAdapter, modelRoute: route }, async () => {
    for (const [source, translation] of [["原文甲", "译文甲"], ["原文乙", "译文乙"]]) {
      await evaluateAutoQaWithModel({ ...common, source, translation, styleProfile: shared, references: evidence.references, qaCases: evidence.qaCases, evidence: evidence.evidence });
    }
  });
  const auto = prompts.filter(item => item.options.requestLabel === "Auto QA");
  const firstUser = auto[0].messages.at(-1).content, secondUser = auto[1].messages.at(-1).content;
  let sharedChars = 0;
  while (sharedChars < firstUser.length && firstUser[sharedChars] === secondUser[sharedChars]) sharedChars += 1;
  const variableAt = firstUser.indexOf(',"multiSentence"');
  assert.ok(variableAt > 0 && sharedChars >= variableAt, "逐条原文和译文之前的共用部分必须逐字一致");
  assert.ok(firstUser.slice(0, variableAt).includes("共用批准译例"));
  assert.ok(firstUser.slice(0, variableAt).includes("共用风格规则"));
  assert.ok(variableAt < firstUser.indexOf('"source":"原文甲"'));

  prompts.length = 0;
  const qaGuidance = [{ source: "反例甲", target: "反例乙", summary: "共用历史反例标记" }];
  const aiqaPack = { ...common, source: "原文甲", requiredTerms: [], preferredTerms: [], protectedTokens: [], qaGuidance, lineLayout: { key: "k1", rules: [{ maxChars: 12, counting: "characters", source: "排版.md", quote: "每行最多 12 字" }], markers: [] } };
  await withRuntimeCall({ modelAdapter, modelRoute: route }, async () => {
    await evaluateTranslationWithModel({ contextPack: aiqaPack, translation: "译文甲", qaCases: qaGuidance });
    await reviseTranslationWithQa({ contextPack: aiqaPack, translation: "译文甲", issues: [{ message: "调整" }], qaCases: qaGuidance });
  });
  const aiqa = prompts.find(item => item.options.requestLabel === "AIQA");
  const revised = prompts.find(item => item.options.requestLabel === "AIQA 修订");
  for (const call of [aiqa, revised]) {
    const text = call.messages.at(-1).content;
    assert.equal(text.split("共用历史反例标记").length - 1, 1, `${call.options.requestLabel} 不能重复发同一份历史反例`);
    assert.ok(text.indexOf("项目风格规范") < text.indexOf("已核对本类文本的换行规定"));
    assert.ok(text.indexOf("人工风格指南") < text.indexOf("已核对本类文本的换行规定"));
  }
  const firstText = contextPackText(aiqaPack, "review");
  const secondText = contextPackText({ ...aiqaPack, source: "原文乙" }, "review");
  const layoutAt = firstText.indexOf("已核对本类文本的换行规定");
  assert.ok(layoutAt > firstText.indexOf("人工风格指南"));
  assert.equal(firstText.slice(0, layoutAt), secondText.slice(0, layoutAt), "不同条目的不同版式不能再截断共用规范");
});

test("AIQA 的系统提示不随单条换行开关变化，换行复核口径只在逐条末尾追加", async () => {
  const calls = [];
  const modelAdapter = async (messages, options) => {
    calls.push({ messages, options });
    return { content: '{"issues":[]}' };
  };
  const pack = {
    targetLanguage: "简体中文", targetLocale: "zh-CN", contentType: "dialogue", domain: "game",
    styleProfile: { version: 1, name: "共用风格", instruction: "共用风格规则" },
    userProfile: { version: 1, instruction: "共用人工指南" }, localeInstruction: "自然的简体中文。"
  };
  await withRuntimeCall({ modelAdapter, modelRoute: route }, async () => {
    await evaluateTranslationWithModel({ contextPack: { ...pack, source: "原文甲" }, translation: "译文甲" });
    await evaluateTranslationWithModel({ contextPack: { ...pack, source: "原文乙", allowLineReflow: true }, translation: "译文乙" });
  });
  assert.equal(calls[0].messages[0].content, calls[1].messages[0].content, "系统提示必须逐字一致");
  const first = calls[0].messages.at(-1).content, second = calls[1].messages.at(-1).content;
  const guideAt = first.indexOf("人工风格指南");
  assert.ok(guideAt > 0);
  const sharedPrefix = first.slice(0, first.indexOf("当前原文："));
  assert.ok(second.startsWith(sharedPrefix), "不同换行开关不能截断前面的共用规范");
  assert.ok(second.indexOf("普通换行按译文语义") > guideAt);
});
