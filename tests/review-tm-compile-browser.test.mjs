import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkbench } from "../dsh/workbench.mjs";
import { workspaceFs } from "./helpers/workspace-fs.mjs";
import { createModelAdapter } from "../dsh/model-adapter.mjs";
import { withRuntimeCall } from "../src/runtime-context.mjs";
import { getLearningTrajectory, getMemories, getResourceLibraries, saveLearningTrajectory } from "../src/store.mjs";

const mqxliff = (items) => `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2" xmlns:mq="MQXliff">
<file original="合并.csv" mq:projectid="fixture" source-language="ja" target-language="zh-cn" datatype="x-MemoQ.DocConverters.MuLiDelimited.MuLiDelimitedConverter">
${items.map((item, index) => `<trans-unit id="${index + 1}" mq:status="Reviewer1Confirmed">
<source xml:space="preserve">${item.source}</source>
<target xml:space="preserve">${item.target}</target>
<context-group><context context-type="x-mmq-context">${item.key}</context></context-group>
</trans-unit>`).join("\n")}
</file></xliff>`;

test("编译主 TM 库的审校稿时自动导入主 TM 并接回学习轨迹", { skip: !process.env.KAMI_BROWSER_TEST_MODULE, timeout: 120000 }, async () => {
  const { chromium } = createRequire(import.meta.url)(process.env.KAMI_BROWSER_TEST_MODULE);
  const directory = await mkdtemp(join(tmpdir(), "kami-review-tm-ui-")), cwd = join(directory, "workspace");
  await mkdir(join(cwd, "TM"), { recursive: true });
  const modelAdapter = createModelAdapter({ llm: { async prepareCall(config) {
    return { config: { ...config, maxTokens: config.maxTokens ?? 32000 }, async *stream() { yield { type: "finish", reason: { kind: "stop" } }; } };
  } } }, { createSystemMessage: (text) => ({ role: "system", content: [{ type: "text", text }] }), BlockAssembler: class { finish = {}; push(chunk) { this.finish = chunk.reason; } blocks() { return [{ type: "text", text: "{}" }]; } } });
  const { fs, close } = await workspaceFs(), workbench = await createWorkbench({ dataDirectory: join(directory, "data"), modelAdapter });
  const context = { cwd, fs, human: true, isKamiSession: true, modelRoute: { provider: "dsh-test", model: "selected-model" } };
  const browser = await chromium.launch({ headless: true, executablePath: process.env.KAMI_BROWSER_EXECUTABLE });
  const server = createServer(async (req, res) => {
    const send = (status, body, type = "application/json") => { res.writeHead(status, { "content-type": type }); res.end(body); };
    try {
      if (req.url === "/") return send(200, html, "text/html; charset=utf-8");
      if (req.url === "/model-catalog") return send(200, JSON.stringify({ ok: true, value: { groups: [] } }));
      if (["/react.js", "/react-dom.js", "/client.js"].includes(req.url)) {
        const file = req.url === "/client.js" ? await readFile(new URL("../dsh/client.js", import.meta.url)) : await readFile(join(process.env.KAMI_REACT_DIRECTORY, req.url === "/react.js" ? "react/umd/react.production.min.js" : "react-dom/umd/react-dom.production.min.js"));
        return send(200, file, "text/javascript");
      }
      if (req.url === "/invoke") {
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        const value = await workbench.perform(JSON.parse(Buffer.concat(chunks).toString()), context);
        return send(200, JSON.stringify({ ok: true, value }));
      }
      send(404, "");
    } catch (error) { send(200, JSON.stringify({ ok: false, error: { message: error.message } })); }
  });
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>:root{--dsw-alias-label-primary:#25312b;--dsw-alias-label-secondary:#58665e;--dsw-alias-label-tertiary:#7b877f;--dsw-alias-bg-layer-1:#f6f8f5;--dsw-alias-bg-layer-2:#fff;--dsw-alias-bg-layer-3:#eaf0e9;--dsw-alias-border-l2:#d9e0d8;--dsw-alias-interactive-bg-hover:#edf2eb;--dsw-alias-brand-primary:#174d40;--dsw-alias-button-primary-fill:#174d40;--dsw-alias-label-primary-foreground:#fff;--dsw-alias-state-error-primary:#b33e38}html,body,#root{margin:0;height:100%;font:13px/1.5 "Microsoft YaHei",sans-serif}</style><div id="root"></div><script src="/react.js"></script><script src="/react-dom.js"></script><script type="module">
  const {React,ReactDOM}=window, factories=new Map(), modules=new Map();
  window.__ModuleLoader__={load:({id,chunk,factory})=>factories.set(chunk?id+'/'+chunk:id,factory)};
  await import('/client.js');
  const require=name=>name==='react'?React:modules.has(name)?modules.get(name):(modules.set(name,factories.get(name)(require)),modules.get(name));
  let Component, props;
  const remote={$mount:async()=>()=>{},kamiUi:{invoke:async(_session,operation)=>(await fetch('/invoke',{method:'POST',body:JSON.stringify(operation)})).json()},session:{prompt:async()=>({ok:true,value:{}}),modelCatalog:async()=>(await fetch('/model-catalog')).json(),selectModel:async()=>({ok:true,value:{}})}};
  const ctx={remote,effect:callback=>callback(),locale:{register(){}},sidebarRightTabs:{register:()=>()=>{}},inject(_keys,callback){return callback(this)},slots:{inject:(_name,callback)=>callback(),register:(options,component)=>{if(options.name==='sidebar.right.pane.tab'){Component=component;props=options.inject();}}}};
  await require('kami-dsh').apply(ctx);
  ReactDOM.createRoot(document.querySelector('#root')).render(React.createElement(Component,{...props,sessionId:'fixture',useSessions:select=>select({byId:{fixture:{projectionValues:{agentPreset:'kami-translator'}}}}),useTabInfo:()=>({tab:{visible:true}}),t:key=>key}));
</script></html>`;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const state = await workbench.workspace({ action: "bind", name: "审校导入回归" }, context);
    const projectId = state.project.id;
    const master = (await getResourceLibraries(projectId)).find((item) => item.kind === "translation_memory" && item.role === "master");
    await writeFile(join(cwd, "TM/合并1.mqxliff"), mqxliff([
      { source: "海辺の戦場", target: "海边战场", key: "CTX_BATTLE" },
      { source: "アテンダとの特訓", target: "与阿添答的特训", key: "CTX_TRAINING" }
    ]));
    await writeFile(join(cwd, ".kami/project.json"), JSON.stringify({
      version: 1, projectId, outputDirectory: "outputs",
      translationMemories: ["TM/合并1.mqxliff"],
      libraryFiles: [{ path: "TM/合并1.mqxliff", purpose: "tm", libraryId: master.id }]
    }, null, 2));
    const trajectoryIds = [];
    await withRuntimeCall({ dataDirectory: join(directory, "data") }, async () => {
      for (const [source, key] of [["海辺の戦場", "CTX_BATTLE"], ["アテンダとの特訓", "CTX_TRAINING"]]) {
        const trajectory = await saveLearningTrajectory({ locale: "zh-CN", project: projectId, contentType: "dialogue", domain: "game", source,
          initialTranslation: "机器稿", finalTranslation: "机器稿", status: "completed",
          contextPack: { entryKey: key }, assetRefs: { sourceFile: "合并.mqxliff" }, events: [] });
        trajectoryIds.push(trajectory.id);
      }
    });
    const page = await browser.newPage({ viewport: { width: 1100, height: 1200 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(12000);
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("button", { name: "资产", exact: true }).click();
    await page.getByRole("button", { name: "记忆库 TM", exact: true }).click();
    await page.getByText("库内关联原文件", { exact: false }).waitFor();
    await page.locator(".library-row").filter({ hasText: "主 TM" }).first().getByRole("button", { name: "打开", exact: true }).click();
    await page.getByRole("button", { name: "让 Agent 编译全部待处理项", exact: true }).click();
    await page.getByText(/主 TM 导入：写入 2 条/).waitFor();
    assert.deepEqual(errors, []);
    const saved = await getMemories("zh-CN", { projectId, limit: 50 });
    assert.equal(saved.length, 2);
    assert.ok(saved.every((item) => item.qualityStatus === "human_approved"));
    const accepted = await Promise.all(trajectoryIds.map((id) => getLearningTrajectory(id)));
    assert.ok(accepted.every((item) => item.humanDecision?.accepted === true));
  } finally {
    await browser.close(); server.close(); await workbench.close(); await close();
    await rm(directory, { recursive: true, force: true });
  }
});
