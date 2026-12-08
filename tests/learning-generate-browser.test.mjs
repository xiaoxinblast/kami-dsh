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
import { getTranslationSkill, listTranslationSkills, saveLearningTrajectory, saveTranslationSkill, updateTranslationSkill } from "../src/store.mjs";

test("学习中心生成候选走后台任务：显示进度并自动出现候选", { skip: !process.env.KAMI_BROWSER_TEST_MODULE, timeout: 120000 }, async () => {
  const { chromium } = createRequire(import.meta.url)(process.env.KAMI_BROWSER_TEST_MODULE);
  const directory = await mkdtemp(join(tmpdir(), "kami-generate-browser-")), cwd = join(directory, "workspace");
  await mkdir(cwd, { recursive: true });
  const modelAdapter = createModelAdapter({ llm: { async prepareCall(config) {
    return { config: { ...config, maxTokens: config.maxTokens ?? 32000 }, async *stream() { yield { type: "finish", reason: { kind: "stop" } }; } };
  } } }, { createSystemMessage: (text) => ({ role: "system", content: [{ type: "text", text }] }), BlockAssembler: class { finish = {}; push(chunk) { this.finish = chunk.reason; } blocks() { return [{ type: "text", text: "{}" }]; } } });
  const finishAdapter = async (messages, options) => {
    if (options?.requestLabel === "翻译技能复盘") {
      const { trajectories } = JSON.parse(messages.at(-1).content);
      return { content: JSON.stringify({ name: "生成测试候选", reason: "人工终稿", strategyPatch: { prompting: { additionalRules: ["按上下文判断指代"] } }, evidenceIds: trajectories.map((item) => item.id) }) };
    }
    if (options?.requestLabel === "AIQA") return { content: '{"issues":[]}' };
    if (options?.requestLabel === "翻译") {
      const match = /"source":"原文(\d+)"/u.exec(JSON.stringify(messages));
      return { content: match ? `终稿${match[1]}` : "终稿" };
    }
    return { content: "{}" };
  };
  const { fs, close } = await workspaceFs(), workbench = await createWorkbench({ dataDirectory: join(directory, "data"), modelAdapter: finishAdapter });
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
    const state = await workbench.workspace({ action: "bind", name: "生成候选回归" }, context);
    const projectId = state.project.id;
    const scope = { locale: "zh-CN", contentType: "dialogue", domain: "game", project: projectId };
    await withRuntimeCall({ dataDirectory: join(directory, "data") }, async () => {
      await saveTranslationSkill({ ...scope, name: "生效版本", status: "champion", version: 1, strategy: {} });
      for (let index = 0; index < 10; index += 1) {
        const trajectory = await saveLearningTrajectory({ ...scope, id: `t-${index}`, source: `原文${index}`, initialTranslation: `机器${index}`, finalTranslation: `终稿${index}`, status: "completed", contextPack: { entryKey: `CTX_${index}`, lineLayout: { markers: [], rules: [] } }, assetRefs: {}, events: [] });
        const { updateLearningTrajectory } = await import("../src/store.mjs");
        await updateLearningTrajectory(trajectory.id, { humanDecision: { accepted: true, finalTranslation: `终稿${index}` } });
      }
    });
    const shots = join(process.cwd(), ".cache/ui-verify/screenshots");
    await mkdir(shots, { recursive: true });
    const page = await browser.newPage({ viewport: { width: 1100, height: 1200 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("button", { name: "学习", exact: true }).click();
    await page.getByText("学习中心", { exact: true }).waitFor();
    await page.locator(".learning-steps > button").nth(1).click();
    await page.getByRole("button", { name: "生成候选策略", exact: true }).click();
    await page.getByText(/已开始生成候选|正在按上下文/).first().waitFor();
    await page.screenshot({ path: join(shots, "learning-progress-running-1100.png"), fullPage: true });
    await page.getByText("生成测试候选", { exact: true }).waitFor({ timeout: 30000 });
    await page.getByText(/已生成候选：快筛/).waitFor();
    assert.deepEqual(errors, []);
    const saved = await withRuntimeCall({ dataDirectory: join(directory, "data") }, () => listTranslationSkills({ ...scope, limit: 50 }));
    assert.equal(saved.filter((item) => item.status === "challenger").length, 1);
    await page.screenshot({ path: join(shots, "learning-generate-job-1100.png"), fullPage: true });
    const candidate = saved.find((item) => item.status === "challenger");
    await withRuntimeCall({ dataDirectory: join(directory, "data") }, async () => {
      const champion = (await getTranslationSkill((await listTranslationSkills({ ...scope, status: "champion", limit: 1 }))[0].id));
      await updateTranslationSkill(champion.id, { metadata: { ...(champion.metadata || {}), learningAutomation: { ...(champion.metadata?.learningAutomation || {}), status: "evaluating", message: "正在后台评测，完成后自动检查门禁", candidateId: candidate.id, jobId: "fixture-job", canContinue: false, updatedAt: new Date().toISOString() } } });
    });
    await page.reload();
    await page.getByRole("button", { name: "学习", exact: true }).click();
    await page.locator(".learning-steps > button").nth(2).getByText("进行中", { exact: true }).waitFor();
    await page.getByText(/当前步骤：评测/).waitFor();
    await page.getByText(/评测进行中：/).waitFor();
    await page.screenshot({ path: join(shots, "learning-progress-evaluating-1100.png"), fullPage: true });
    await page.setViewportSize({ width: 380, height: 1400 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, "learning-progress-380.png"), fullPage: true });
  } finally {
    await browser.close(); server.close(); await workbench.close(); await close();
    await rm(directory, { recursive: true, force: true });
  }
});
