import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkbench } from "../dsh/workbench.mjs";
import { workspaceFs } from "./helpers/workspace-fs.mjs";
import { withRuntimeCall } from "../src/runtime-context.mjs";
import { saveAsset, saveResourceLibrary } from "../src/store.mjs";

test("翻译时 AI 能看到术语库条目，跨语体术语也带适用范围提示", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kami-term-injection-")), cwd = join(directory, "workspace");
  await mkdir(cwd, { recursive: true });
  const { fs, close } = await workspaceFs();
  const captured = [];
  const workbench = await createWorkbench({
    dataDirectory: join(directory, "data"),
    modelAdapter: async (messages, options) => {
      captured.push({ label: options?.requestLabel || "", messages });
      if (options?.requestLabel === "AIQA") return { content: '{"issues":[]}' };
      return { content: "下一步" };
    }
  });
  const context = { cwd, fs, human: true, isKamiSession: true, modelRoute: { provider: "dsh-test", model: "selected-model" } };
  try {
    const state = await workbench.workspace({ action: "bind", name: "术语注入验收" }, context);
    const projectId = state.project.id;
    await withRuntimeCall({ dataDirectory: join(directory, "data") }, async () => {
      const library = await saveResourceLibrary({ projectId, name: "术语库", kind: "term_base", role: "reference", enabled: true, priority: 1 });
      await saveAsset("zh-CN", {
        projectId, libraryId: library.id, source: "次へ", target: "下一步",
        status: "approved", enforcement: "preferred",
        contentTypes: ["ui"], domains: ["general"], contentTags: ["button_label"]
      });
    });
    const result = await workbench.invoke({
      path: "/api/translate",
      method: "POST",
      body: { locale: "zh-CN", projectId, source: "次へを押してください。", contentType: "dialogue", domain: "game" }
    }, context);
    assert.ok(String(result.translation || "").trim(), "翻译应返回结果");
    const translationPrompt = captured.find((item) => item.label === "翻译")?.messages || [];
    const text = JSON.stringify(translationPrompt);
    assert.match(text, /次へ/u, "原文中的术语应出现在提示里");
    assert.match(text, /下一步/u, "术语登记译法应发给 AI");
    assert.match(text, /语体 ui/u, "术语的适用范围应以文本形式提供");
    assert.match(text, /请优先采用登记译法|请优先采用该登记译法/u, "精确命中的登记术语应优先采用");
    assert.match(text, /次へ/u, "术语以结构化条目下发");
    assert.match(text, /下一步/u);
    assert.match(text, /exact/u);
    assert.match(text, /语体 ui/u);
    assert.match(text, /button_label/u);
  } finally {
    await workbench.close();
    await close();
    await rm(directory, { recursive: true, force: true });
  }
});
