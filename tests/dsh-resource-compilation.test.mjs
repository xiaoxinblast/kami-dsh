import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ExcelJS from "exceljs";
import { createWorkbench } from "../dsh/workbench.mjs";
import { createWorkspaceReferenceTools } from "../dsh/reference-tools.mjs";
import { workspaceFs } from "./helpers/workspace-fs.mjs";

async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), "kami-resource-compile-")), cwd = join(directory, "workspace"), dataDirectory = join(directory, "data");
  await mkdir(cwd);
  const { fs, close } = await workspaceFs(), messages = [];
  const modelAdapter = async (input, options) => {
    messages.push(JSON.stringify(input));
    if (options.tools?.some((tool) => tool.function.name === "list_style_guide_files") && !input.some((message) => message.role === "tool")) return { content: "", toolCalls: [{ id: "guide", function: { name: "read", arguments: '{"file_path":"style.custom"}' } }] };
    return { content: options.requestLabel?.startsWith("Auto QA") ? '{"issues":[]}' : "装备星刃。" };
  };
  let workbench = await createWorkbench({ dataDirectory, modelAdapter });
  const context = { cwd, fs, human: true, signal: new AbortController().signal };
  context.referenceTools = (options) => createWorkspaceReferenceTools({ fs, workingDirectory: { get: () => cwd }, tools: {
    getAll: () => [{ name: "read", parameters: { type: "object", properties: { file_path: { type: "string" } } } }],
    execute: async ({ calls: [call] }) => ({ results: [{ callId: call.id, result: { content: [{ type: "text", text: await readFile(resolve(cwd, JSON.parse(call.arguments).file_path), "utf8") }] } }] })
  } }, { session: {} }, options, context.signal);
  try {
    const state = await workbench.workspace({ action: "bind", name: "资源编译验收" }, context);
    const compile = async (path, purpose, content) => {
      const linked = await workbench.importFile({ path, purpose }, context);
      const compiledPath = `.kami/compiled/${purpose}.json`;
      await mkdir(join(cwd, ".kami/compiled"), { recursive: true });
      await writeFile(join(cwd, compiledPath), JSON.stringify({ source: { path: linked.path, hash: linked.hash }, ...content }));
      return workbench.importFile({ path, purpose, compiledPath }, context);
    };
    await run({ cwd, dataDirectory, context, state, messages, compile, get workbench() { return workbench; }, restart: async () => {
      await workbench.close();
      workbench = await createWorkbench({ dataDirectory, modelAdapter });
    } });
  } finally {
    await workbench.close(); await close();
    assert.ok(directory.startsWith(join(tmpdir(), "kami-resource-compile-")));
    await rm(directory, { recursive: true, force: true });
  }
}

test("linking nonstandard files offers agent compilation and accepts native results without a source layout template", async () => fixture(async ({ cwd, workbench, context, compile, state, messages }) => {
  const originals = { "terms.custom": "第三列是词名：星の剣；第七列是译名：星刃_术语探针；说明：装备名称。", "tm.custom": "旧译：星の剣を装備します。 → TM_句对探针。", "style.custom": "译文保持简洁。风格末尾探针_8137。" };
  for (const [path, text] of Object.entries(originals)) await writeFile(join(cwd, path), text);
  const pending = await workbench.importFile({ path: "terms.custom", purpose: "terms" }, context);
  assert.equal(pending.compilation.status, "pending");
  const terms = await compile("terms.custom", "terms", { terms: [{ ja: "星の剣", zh: "星刃_术语探针", note: "装备名称_备注探针" }] });
  const tm = await compile("tm.custom", "tm", { entries: [{ source: "星の剣を装備します。", target: "TM_句对探针。", context: "装备界面", file: "历史工作表" }] });
  const guide = await compile("style.custom", "style-guide", { format: "kami-guide-v1", complete: true, style_guide: originals["style.custom"] });
  assert.equal(terms.compilation.status, "ready");
  assert.equal(terms.compilation.itemCount, 1);
  assert.equal(tm.compilation.itemCount, 1);
  assert.equal(guide.compilation.status, "ready");
  await writeFile(join(cwd, "source.txt"), "星の剣を装備します。");
  const prepared = await workbench.importFile({ path: "source.txt" }, context);
  const snapshot = (await workbench.store.request(`/items/batch_runs/${prepared.batchId}`)).runner_options.workspaceSnapshot;
  assert.equal(snapshot.terms[0].target, "星刃_术语探针");
  assert.equal(snapshot.terms[0].note, "装备名称_备注探针");
  assert.equal(snapshot.memories[0].target, "TM_句对探针。");
  assert.equal(snapshot.memories[0].context, "装备界面");
  assert.match(snapshot.guide.instruction, /风格末尾探针_8137/);
  assert.equal(snapshot.resources.find((resource) => resource.purpose === "style-guide").reader, "compiled");
  assert.ok(snapshot.resources.filter((resource) => resource.purpose !== "style-guide").every((resource) => resource.reader === "agent"));
  for (const kind of ["term", "tm"]) assert.equal((await workbench.invoke({ path: `/api/library-entries?projectId=${state.project.id}&locale=zh-CN&kind=${kind}` }, context)).total, 0);
  await workbench.invoke({ path: "/api/translate", method: "POST", body: { batchId: prepared.batchId, projectId: state.project.id, locale: "zh-CN", source: "星の剣を装備します。", qualityTier: "fast", reflect: false } }, context);
  for (const probe of ["星刃_术语探针", "装备名称_备注探针", "TM_句对探针", "style.custom", "风格末尾探针_8137"]) assert.ok(messages.some((message) => message.includes(probe)), `${probe} must reach the translation model`);
  for (const [path, text] of Object.entries(originals)) assert.equal(await readFile(join(cwd, path), "utf8"), text);
}));

test("compiled resources survive restart, invalidate by source hash, and leave older batches frozen", async () => fixture(async (env) => {
  const { cwd, context, compile } = env;
  await writeFile(join(cwd, "guide.custom"), "源文件第一版");
  await compile("guide.custom", "tm", { entries: [{ source: "原文", target: "编译记忆第一版" }] });
  await writeFile(join(cwd, "source.txt"), "星の剣を装備します。");
  const first = await env.workbench.importFile({ path: "source.txt" }, context);
  await env.restart();
  assert.equal((await env.workbench.importFile({ path: "guide.custom", purpose: "tm" }, context)).compilation.status, "ready");
  const second = await env.workbench.importFile({ path: "source.txt" }, context);
  assert.match((await env.workbench.store.request(`/items/batch_runs/${second.batchId}`)).runner_options.workspaceSnapshot.memories[0].target, /编译记忆第一版/);
  await writeFile(join(cwd, "guide.custom"), "源文件第二版");
  assert.equal((await env.workbench.importFile({ path: "guide.custom", purpose: "tm" }, context)).compilation.status, "pending");
  await assert.rejects(env.workbench.importFile({ path: "guide.custom", purpose: "tm", compiledPath: ".kami/compiled/tm.json" }, context), /版本|哈希|hash/);
  await compile("guide.custom", "tm", { entries: [{ source: "原文", target: "编译记忆第二版" }] });
  const latest = await env.workbench.importFile({ path: "source.txt" }, context);
  assert.match((await env.workbench.store.request(`/items/batch_runs/${latest.batchId}`)).runner_options.workspaceSnapshot.memories[0].target, /编译记忆第二版/);
  assert.match((await env.workbench.store.request(`/items/batch_runs/${first.batchId}`)).runner_options.workspaceSnapshot.memories[0].target, /编译记忆第一版/);
}));

test("both cached compilation and task pairs reject memoQ metadata while preserving normal identical text", async () => fixture(async ({ cwd, workbench, context, compile }) => {
  const protection = "DO NOT DELETE THIS ROW. When moving columns, make sure you move this row as well.";
  await writeFile(join(cwd, "tm.custom"), `${protection}\nAlpha\n設定を開きます。`);
  const entries = [{ source: protection, target: protection }, { source: "Japanese", target: "Chinese Simplified" }, { source: "", target: "空原文" }, { source: "Alpha", target: "Alpha" }, { source: "設定を開きます。", target: "打开设置。" }];
  const compiled = await compile("tm.custom", "tm", { entries });
  assert.equal(compiled.compilation.itemCount, 2);
  assert.equal(compiled.compilation.skippedCount, 3);
  await writeFile(join(cwd, "source.txt"), "設定を開きます。");
  for (const resourceContext of [undefined, [{ path: "tm.custom", hash: compiled.hash, pairs: entries }]]) {
    const prepared = await workbench.importFile({ path: "source.txt", resourceContext }, context);
    const snapshot = (await workbench.store.request(`/items/batch_runs/${prepared.batchId}`)).runner_options.workspaceSnapshot;
    assert.deepEqual(snapshot.memories.map((item) => item.source), ["Alpha", "設定を開きます。"]);
  }
}));

test("inline agent compilation is persisted and invalid compilation never reports ready", async () => fixture(async ({ cwd, workbench, context }) => {
  await writeFile(join(cwd, "guide.custom"), "正式规则");
  const linked = await workbench.importFile({ path: "guide.custom", purpose: "tm" }, context);
  const compiled = await workbench.importFile({ path: "guide.custom", purpose: "tm", resourceContext: [{ path: linked.path, hash: linked.hash, pairs: [{ source: "設定を開く。", target: "打开设置。" }] }] }, context);
  assert.equal(compiled.compilation.status, "ready");
  assert.equal((await workbench.importFile({ path: "guide.custom", purpose: "tm" }, context)).compilation.status, "ready");
  await assert.rejects(workbench.importFile({ path: "guide.custom", purpose: "tm", resourceContext: [{ path: linked.path, hash: linked.hash, pairs: [] }] }, context), /句对|编译|查阅/);
  await assert.rejects(workbench.importFile({ path: "guide.custom", purpose: "tm", compiledPath: "../outside.json" }, context), /路径|越界/);
  await writeFile(join(cwd, "broken.json"), JSON.stringify({ source: { path: "other.custom", hash: linked.hash }, entries: [{ source: "原文", target: "译文" }] }));
  await assert.rejects(workbench.importFile({ path: "guide.custom", purpose: "tm", compiledPath: "broken.json" }, context), /来源|路径/);
  await writeFile(join(cwd, "empty.json"), JSON.stringify({ resources: [] }));
  await assert.rejects(workbench.importFile({ path: "guide.custom", purpose: "tm", compiledPath: "empty.json" }, context), /非空/);
}));

test("bulk configuration reports compilation work without requiring fixed input formats", async () => fixture(async ({ cwd, workbench, context, compile }) => {
  await writeFile(join(cwd, "terms.custom"), "不固定排版的术语资料");
  await writeFile(join(cwd, "guide.custom"), "不固定排版的风格指南");
  const state = await workbench.workspace({ action: "configure", resources: { terms: ["terms.custom"], styleGuides: ["guide.custom"] } }, context);
  assert.equal(state.compilations.length, 2);
  assert.deepEqual(state.compilations.map(item => item.purpose).sort(), ["style-guide", "terms"]);
  assert.ok(state.compilations.every((item) => item.compilation.status === "pending"));
  const next = await workbench.workspace({ action: "configure", resources: { styleGuides: ["guide.custom"] } }, context);
  assert.equal(next.compilations[0].compilation.status, "pending");
}));

test("existing compiled guide caches are ignored when linking originals and creating new batches", async () => fixture(async ({ cwd, dataDirectory, workbench, context, state }) => {
  await writeFile(join(cwd, "guide.custom"), "原件中的当前指南");
  await writeFile(join(cwd, "source.txt"), "設定を開きます。");
  const group = { workspace: state.workspace, projectId: state.project.id, purpose: "style-guide", libraryId: "" };
  const oldPath = join(dataDirectory, "runtime", "compiled-resources", createHash("sha256").update(JSON.stringify([state.workspace, state.project.id, "style-guide", ""])).digest("hex") + ".json");
  await mkdir(join(dataDirectory, "runtime", "compiled-resources"), { recursive: true });
  await writeFile(oldPath, JSON.stringify({ version: 2, ...group, sources: [{ path: "guide.custom", hash: createHash("sha256").update("原件中的当前指南").digest("hex") }], guides: [{ text: "旧编译正文不得使用", origins: [{ path: "guide.custom" }] }] }));
  const before = await readFile(oldPath, "utf8");
  const linked = await workbench.importFile({ path: "guide.custom", purpose: "style-guide" }, context);
  assert.equal(linked.compilation.status, "pending");
  assert.equal((await workbench.workspace({ action: "compilations", selection: [{ path: "guide.custom", purpose: "style-guide" }] }, context)).groups[0].files[0].status, "pending");
  const prepared = await workbench.importFile({ path: "source.txt" }, context);
  const snapshot = (await workbench.store.request(`/items/batch_runs/${prepared.batchId}`)).runner_options.workspaceSnapshot;
  assert.equal(snapshot.guide, null);
  assert.doesNotMatch(JSON.stringify(snapshot), /旧编译正文|原件中的当前指南/);
  assert.equal(snapshot.resources[0].reader, "agent-native");
  assert.equal(await readFile(oldPath, "utf8"), before, "old caches remain untouched for history");
}));

test("multi-file updates share one library file and snapshots merge only current source contributions", async () => fixture(async ({ cwd, dataDirectory, workbench, context }) => {
  for (const path of ["a.custom", "b.custom"]) await writeFile(join(cwd, path), path);
  await workbench.workspace({ action: "configure", resources: { translationMemories: ["a.custom", "b.custom"] } }, context);
  const plan = await workbench.workspace({ action: "compilations" }, context);
  assert.equal(plan.groups.length, 1); assert.equal(plan.groups[0].files.length, 2);
  const group = plan.groups[0], compiledPath = ".kami/compiled/library.json";
  await mkdir(join(cwd, ".kami/compiled"), { recursive: true });
  await writeFile(join(cwd, compiledPath), JSON.stringify({ resources: group.files.map((source, index) => ({ path: source.path, hash: source.hash,
    entries: [{ source: "設定を開きます。", target: "打开设置。", note: `来源${index}` }, { source: `別の文章${index}`, target: `其他句子${index}` }] })) }));
  const merged = await workbench.importFile({ path: "a.custom", purpose: "tm", libraryId: group.libraryId, compiledPath }, context);
  assert.equal(merged.compilation.libraryItemCount, 3); assert.equal(merged.compilation.duplicateCount, 1);
  assert.equal(merged.compilation.compiledFile, group.compiledFile);
  assert.equal((await readdir(join(dataDirectory, "runtime/compiled-resources"))).length, 1);
  await writeFile(join(cwd, "source.txt"), "設定を開きます。");
  const first = await workbench.importFile({ path: "source.txt" }, context);
  const snapshot = (await workbench.store.request(`/items/batch_runs/${first.batchId}`)).runner_options.workspaceSnapshot;
  assert.equal(snapshot.memories.length, 3);
  assert.equal(snapshot.memories.find((item) => item.source === "設定を開きます。").note, "来源0\n来源1");
  await writeFile(join(cwd, "a.custom"), "a 更新");
  const pending = await workbench.workspace({ action: "compilations", selection: [{ path: "a.custom", purpose: "tm" }] }, context);
  assert.equal(pending.groups[0].files.length, 1); assert.equal(pending.groups[0].files[0].status, "pending");
  const source = pending.groups[0].files[0];
  await workbench.importFile({ path: source.path, purpose: "tm", resourceContext: [{ path: source.path, hash: source.hash, pairs: [{ source: "更新", target: "新内容" }] }] }, context);
  const ready = await workbench.workspace({ action: "compilations" }, context);
  assert.ok(ready.groups[0].files.every((item) => item.status === "ready"));
  const next = await workbench.importFile({ path: "source.txt" }, context);
  const latest = (await workbench.store.request(`/items/batch_runs/${next.batchId}`)).runner_options.workspaceSnapshot;
  assert.ok(latest.memories.some((item) => item.target === "新内容"));
  assert.ok(latest.memories.some((item) => item.target === "其他句子1"));
  assert.ok(!latest.memories.some((item) => item.target === "其他句子0"));
  assert.equal(latest.memories.find((item) => item.source === "設定を開きます。").note, "来源1");
  assert.equal(snapshot.memories.find((item) => item.source === "設定を開きます。").note, "来源0\n来源1");
}));

test("library deduplication preserves TM identities, term applicability and duplicate row origins", async () => fixture(async ({ cwd, workbench, context, compile }) => {
  await writeFile(join(cwd, "tm.custom"), "相同句对的不同条目");
  const pair = { source: "設定", target: "设置" };
  const tm = await compile("tm.custom", "tm", { entries: [{ ...pair, entryId: "a", rowNumber: 1 }, { ...pair, entryId: "b", rowNumber: 2 }, { ...pair, entryId: "a", rowNumber: 3 }] });
  assert.equal(tm.compilation.libraryItemCount, 2);
  assert.equal(tm.compilation.duplicateCount, 1);
  await writeFile(join(cwd, "terms.custom"), "适用范围与约束不同的术语");
  const term = { ja: pair.source, zh: pair.target, domain: "game", contentType: "ui", enforcement: "preferred" };
  const terms = await compile("terms.custom", "terms", { terms: [term, { ...term, domain: "marketing" }, { ...term, contentType: "dialogue" }, { ...term, enforcement: "mandatory" }, { ...term, preserveOriginal: true }] });
  assert.equal(terms.compilation.libraryItemCount, 5);
  await writeFile(join(cwd, "source.txt"), "設定");
  const prepared = await workbench.importFile({ path: "source.txt" }, context);
  const snapshot = (await workbench.store.request(`/items/batch_runs/${prepared.batchId}`)).runner_options.workspaceSnapshot;
  assert.equal(snapshot.memories.length, 2);
  assert.deepEqual(snapshot.memories.find((item) => item.entryId === "a").origins.map((origin) => origin.rowNumber), [1, 3]);
  assert.equal(snapshot.terms.length, 5);
  assert.ok(snapshot.terms.some((item) => item.domain === "marketing"));
  assert.ok(snapshot.terms.some((item) => item.contentType === "dialogue"));
}));

test("badge status refresh reuses unchanged source hashes and observes compiled updates and source changes", async () => fixture(async ({ cwd, workbench, context, compile }) => {
  await writeFile(join(cwd, "tm.custom"), "源文件第一版");
  await workbench.importFile({ path: "tm.custom", purpose: "tm" }, context);
  const original = context.fs.readByteRange.bind(context.fs);
  let reads = 0;
  context.fs.readByteRange = async (...args) => { if (context.fs.processPath(args[0]).endsWith("tm.custom")) reads++; return original(...args); };
  const status = async () => (await workbench.workspace({ action: "compilations" }, context)).groups[0].files[0].status;
  assert.equal(await status(), "pending");
  const initial = reads;
  assert.ok(initial > 0);
  assert.equal(await status(), "pending"); assert.equal(reads, initial, "unchanged large files must not be rehashed on every badge refresh");
  await compile("tm.custom", "tm", { entries: [{ source: "設定", target: "设置" }] });
  const compiled = reads;
  assert.equal(await status(), "ready"); assert.equal(reads, compiled, "saving the library invalidates coverage without rereading the unchanged original");
  await writeFile(join(cwd, "tm.custom"), "源文件第二版，内容发生变化");
  assert.equal(await status(), "pending"); assert.ok(reads > compiled);
  await rm(join(cwd, "tm.custom"));
  const missing = await workbench.workspace({ action: "compilations" }, context);
  assert.equal(missing.groups[0].files.length, 0);
  assert.equal(missing.failures[0].path, "tm.custom");
}));

test("first library update migrates unchanged per-file caches without recompiling unselected originals", async () => fixture(async ({ cwd, dataDirectory, workbench, context, compile }) => {
  for (const path of ["a.custom", "b.custom"]) await writeFile(join(cwd, path), path);
  await workbench.workspace({ action: "configure", resources: { translationMemories: ["a.custom", "b.custom"] } }, context);
  const source = await workbench.importFile({ path: "b.custom", purpose: "tm", register: false }, context);
  const root = (await workbench.workspace({}, context)).workspace;
  const digest = createHash("sha256").update(`${root}\0tm\0b.custom`).digest("hex");
  const folder = join(dataDirectory, "runtime/compiled-resources", digest);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, `${source.hash}.json`), JSON.stringify({ version: 1, purpose: "tm", source: { path: source.path, hash: source.hash }, parsed: { candidates: [{ source: "旧资料", target: "保留旧编译" }] } }));
  const plan = await workbench.workspace({ action: "compilations" }, context);
  assert.equal(plan.groups[0].files.find((item) => item.path === "a.custom").status, "pending");
  assert.equal(plan.groups[0].files.find((item) => item.path === "b.custom").status, "ready", "valid older compilation must not be sent to the agent again");
  const result = await compile("a.custom", "tm", { entries: [{ source: "新资料", target: "新增编译" }] });
  assert.equal(result.compilation.libraryItemCount, 2);
  const record = JSON.parse(await readFile(result.compilation.compiledFile, "utf8"));
  assert.equal(record.sources.length, 2);
  assert.ok(record.candidates.some((item) => item.target === "保留旧编译"));
}));

test("link and configure compile every supported source locally, preserve provenance and cache by hash", async () => fixture(async (env) => {
  const { cwd, context, messages } = env;
  const workbook = new ExcelJS.Workbook();
  for (const [sheet, target] of [["道具", "星石"], ["技能", "星晶"]]) {
    const page = workbook.addWorksheet(sheet);
    page.addRows([["备注", "日语", "简体中文"], [sheet, "星の石", target]]);
  }
  await workbook.xlsx.writeFile(join(cwd, "terms.xlsx"));
  const guide = "# 指南\n\n| 正例 | 反例 |\n|---|---|\n|保存|存盘|";
  const xml = '<xliff version="1.2"><file original="dialogue" source-language="ja-JP" target-language="zh-CN"><body><trans-unit id="42"><source>猫&amp;#65;</source><target>猫咪</target><note>台词</note></trans-unit></body></file></xliff>';
  const tmx = '<tmx version="1.4"><header srclang="ja"/><body><tu tuid="123"><prop type="scene">仓库</prop><note>拾取</note><tuv xml:lang="zh-Hans"><seg>钥匙</seg></tuv><tuv xml:lang="ja"><seg>鍵</seg></tuv></tu></body></tmx>';
  const files = { "style.md": guide, "plain.txt": "采用简体中文。", "terms.csv": '原文,译文,备注\n星,星星,"夜空, 天体"\n', "tm.tsv": "source\ttarget\tcontext\n旅に出る\t出发旅行\t地图", "cat.xliff": xml, "cat.mqxliff": xml, "keys.tmx": tmx };
  for (const [file, value] of Object.entries(files)) await writeFile(join(cwd, file), value);
  const resources = { terms: ["terms.xlsx", "terms.csv"], translationMemories: ["tm.tsv", "keys.tmx", "cat.xliff", "cat.mqxliff"], styleGuides: ["style.md", "plain.txt"] };
  const configured = await env.workbench.workspace({ action: "configure", resources }, context);
  assert.equal(configured.compilations.length, 8);
  assert.ok(configured.compilations.every(({ compilation }) => compilation.status === "ready" && compilation.method === "local"));
  const info = await env.workbench.importFile({ path: "terms.xlsx", purpose: "terms" }, context);
  assert.equal(info.compilation.itemCount, 2);
  const before = await readFile(info.compilation.compiledFile);
  const fullRead = context.fs.readBytes.bind(context.fs);
  context.fs.readBytes = (target, ...args) => {
    assert.ok(!context.fs.processPath(target).endsWith("terms.xlsx"), "unchanged workbook should never reach the parser");
    return fullRead(target, ...args);
  };
  await env.restart();
  assert.equal((await env.workbench.importFile({ path: "terms.xlsx", purpose: "terms" }, context)).compilation.status, "ready");
  assert.deepEqual(await readFile(info.compilation.compiledFile), before);
  await writeFile(join(cwd, "source.txt"), "猫");
  const prepare = async () => {
    const batch = await env.workbench.importFile({ path: "source.txt" }, context);
    return (await env.workbench.store.request(`/items/batch_runs/${batch.batchId}`)).runner_options.workspaceSnapshot;
  };
  const snapshot = await prepare();
  assert.match(snapshot.guide.instruction, /\| 正例 \| 反例 \|/u);
  assert.deepEqual(snapshot.terms.filter((t) => t.source === "星の石").map((t) => [t.target, t.origins[0].sheet, t.origins[0].rowNumber]), [["星石", "道具", 2], ["星晶", "技能", 2]]);
  assert.equal(snapshot.terms.find((t) => t.source === "星").note, "夜空, 天体");
  assert.equal(snapshot.memories.find((t) => t.target === "出发旅行").context, "地图");
  const key = snapshot.memories.find((t) => t.target === "钥匙"), cat = snapshot.memories.find((t) => t.target === "猫咪");
  assert.deepEqual([key.entryId, key.context, key.note], ["123", "scene: 仓库", "拾取"]);
  assert.equal(cat.source, "猫&#65;");
  assert.deepEqual([cat.entryId, cat.file, cat.context, cat.origins.length], ["42", "dialogue", "台词", 2]);
  await writeFile(join(cwd, "terms.csv"), "原文,译文,译文\n星,天星,星");
  const ambiguous = await env.workbench.importFile({ path: "terms.csv", purpose: "terms" }, context);
  assert.equal(ambiguous.compilation.status, "pending"); assert.match(ambiguous.compilation.reason, /2 个.*译文列/);
  await env.restart();
  const pending = await prepare();
  assert.ok(!pending.terms.some((t) => t.source === "星"));
  assert.equal(pending.resources.find((r) => r.path === "terms.csv").reader, "pending");
  assert.equal(pending.terms.length, 2);
  const preview = await env.workbench.importFile({ path: "terms.csv", purpose: "terms", register: false }, context);
  assert.equal(preview.compilation.reason, ambiguous.compilation.reason);
  await writeFile(join(cwd, "terms.csv"), "原文,译文\n星,天星");
  const plan = await env.workbench.workspace({ action: "compilations", localFirst: true }, context);
  assert.ok(plan.groups.every((g) => g.files.every((f) => f.status === "ready")));
  assert.equal((await prepare()).terms.find((t) => t.source === "星").target, "天星");
  assert.deepEqual(messages, []);
}));

test("incomplete sheets, XML and illustrated guides give per-file reasons without publishing partial entries", async () => fixture(async ({ cwd, workbench, context, messages }) => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("术语").addRows([["日语", "译文"], ["猫", "猫"]]);
  workbook.addWorksheet("补录").addRows([["原文", "译文"], ["欠ける", ""]]);
  await workbook.xlsx.writeFile(join(cwd, "mixed.xlsx"));
  const xliff = (lang, target) => `<xliff version="1.2"><file source-language="ja" target-language="${lang}"><body><trans-unit id="b"><source>刀</source><target>${target}</target></trans-unit></body></file></xliff>`;
  const cases = [
    ["terms", "mixed.xlsx", null, /补录.*2 行.*缺少/],
    ["tm", "inline.xlf", xliff("zh-CN", "刀<x id='1'/>"), /内联/],
    ["tm", "wrong.xliff", xliff("zh-TW", "刀"), /语言/],
    ["tm", "bad.tmx", "<tmx><body><tu><tuv xml:lang='ja'><seg>犬</seg></tuv></tu></body></tmx>", /日语和简中/],
    ["style-guide", "image.md", "规则见图。\n![例外](example.png)", /图片/],
    ["style-guide", "invalid.txt", Buffer.from([0xff, 0x81]), /解码/]
  ];
  for (const [purpose, path, content, expected] of cases) {
    if (content !== null) await writeFile(join(cwd, path), content);
    const result = await workbench.importFile({ path, purpose }, context);
    assert.equal(result.registered, true);
    assert.equal(result.compilation.status, "pending"); assert.match(result.compilation.reason, expected);
    assert.equal(result.compilation.libraryItemCount, 0);
  }
  const plan = await workbench.workspace({ action: "compilations" }, context);
  assert.equal(plan.groups.flatMap((g) => g.files).filter((f) => f.reason).length, cases.length);
  assert.deepEqual(messages, []);
}));
