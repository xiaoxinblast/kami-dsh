import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkbench } from "../dsh/workbench.mjs";
import { workspaceFs } from "./helpers/workspace-fs.mjs";
import { createModelAdapter } from "../dsh/model-adapter.mjs";
import { withRuntimeCall } from "../src/runtime-context.mjs";
import { saveAsset, saveResourceLibrary } from "../src/store.mjs";

test("术语库打开后能看到已有条目，库列表显示实时条目数", { skip: !process.env.KAMI_BROWSER_TEST_MODULE, timeout: 120000 }, async () => {
  const { chromium } = createRequire(import.meta.url)(process.env.KAMI_BROWSER_TEST_MODULE);
  const directory = await mkdtemp(join(tmpdir(), "kami-term-library-")), cwd = join(directory, "workspace");
  await mkdir(cwd, { recursive: true });
  const modelAdapter = createModelAdapter({ llm: { async prepareCall(config) {
    return { config: { ...config, maxTokens: config.maxTokens ?? 32000 }, async *stream() { yield { type: "finish", reason: { kind: "stop" } }; } };
  } } }, { createSystemMessage: (text) => ({ role: "system", content: [{ type: "text", text }] }), BlockAssembler: class { finish = {}; push(chunk) { this.finish = chunk.reason; } blocks() { return [{ type: "text", text: "{}" }]; } } });
  const { fs, close } = await workspaceFs(), workbench = await createWorkbench({ dataDirectory: join(directory, "data"), modelAdapter });
  const context = { cwd, fs, human: true, isKamiSession: true, modelRoute: { provider: "dsh-test", model: "selected-model" } };
  const browser = await chromium.launch({ headless: true, executablePath: process.env.KAMI_BROWSER_EXECUTABLE });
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
  const server = createServer(async (req, res) => {
    try {
      if (req.url === "/") { res.setHeader("content-type", "text/html; charset=utf-8"); return res.end(html); }
      if (req.url === "/model-catalog") return res.end(JSON.stringify({ ok: true, value: { groups: [] } }));
      if (["/react.js", "/react-dom.js", "/client.js"].includes(req.url)) {
        res.setHeader("content-type", "text/javascript");
        return res.end(await readFile(req.url === "/client.js" ? new URL("../dsh/client.js", import.meta.url) : join(process.env.KAMI_REACT_DIRECTORY, req.url === "/react.js" ? "react/umd/react.production.min.js" : "react-dom/umd/react-dom.production.min.js")));
      }
      if (req.url === "/invoke") {
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        const value = await workbench.perform(JSON.parse(Buffer.concat(chunks).toString()), context);
        res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ ok: true, value }));
      }
      res.writeHead(404); res.end();
    } catch (error) { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ok: false, error: { message: error.message } })); }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const state = await workbench.workspace({ action: "bind", name: "术语库回归" }, context);
    const projectId = state.project.id;
    await withRuntimeCall({ dataDirectory: join(directory, "data") }, async () => {
      const library = await saveResourceLibrary({ projectId, name: "术语库", kind: "term_base", role: "reference", enabled: true, priority: 1 });
      for (const [index, source] of ["次へ", "戻る", "閉じる", "キャンセル"].entries()) {
        await saveAsset("zh-CN", { projectId, libraryId: library.id, source, target: ["下一步", "返回", "关闭", "取消"][index], status: "approved", enforcement: "preferred", contentTypes: ["ui"], domains: ["general"], contentTags: ["button_label"] });
      }
    });
    const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("button", { name: "资产", exact: true }).click();
    await page.getByRole("button", { name: /术语库/ }).first().click();
    await page.getByText("库内关联原文件", { exact: false }).waitFor();
    const shots = join(process.cwd(), ".cache/ui-verify/screenshots");
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: join(shots, "term-library-list-1100.png"), fullPage: true });
    const libraryRow = page.locator(".library-row").filter({ hasText: /4 条/u }).first();
    assert.ok(await libraryRow.count(), "库列表应显示实时条目数");
    await libraryRow.getByRole("button", { name: "打开", exact: true }).click();
    // 术语库打开后默认就是"已有条目"，不需要再点一次页签。
    await page.getByText("次へ", { exact: true }).waitFor();
    await page.screenshot({ path: join(shots, "term-library-entries-1100.png"), fullPage: true });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close(); server.close(); await workbench.close(); await close();
    await rm(directory, { recursive: true, force: true });
  }
});
