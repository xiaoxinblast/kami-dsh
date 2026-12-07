import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkbench } from "../dsh/workbench.mjs";
import { withRuntimeCall } from "../src/runtime-context.mjs";
import { clearKamiModelRoute, readKamiModelRoute, resolveKamiModelRoute, saveKamiModelRoute } from "../src/model-route-store.mjs";

function modelAdapter() {
  return async () => ({ content: "" });
}

test("Kami 任务模型选择独立持久化；未设置时回退到 DSH 会话模型", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kami-model-route-"));
  try {
    await withRuntimeCall({ dataDirectory: directory }, async () => {
      assert.equal(readKamiModelRoute(), null);
      assert.deepEqual(resolveKamiModelRoute({ provider: "dsh", model: "session" }), { provider: "dsh", model: "session" });
      assert.deepEqual(saveKamiModelRoute({ provider: "custom", model: "kami-model", reasoningEffort: "max" }), { provider: "custom", model: "kami-model", reasoningEffort: "max" });
      assert.deepEqual(readKamiModelRoute(), { provider: "custom", model: "kami-model", reasoningEffort: "max" });
      assert.deepEqual(resolveKamiModelRoute({ provider: "dsh", model: "session" }), { provider: "custom", model: "kami-model", reasoningEffort: "max" });
      assert.deepEqual(saveKamiModelRoute({ provider: "custom", model: "kami-model", reasoningEffort: "" }), { provider: "custom", model: "kami-model" });
      assert.throws(() => saveKamiModelRoute({ provider: "custom" }), /提供商和模型/);
      clearKamiModelRoute();
      assert.equal(readKamiModelRoute(), null);
      assert.deepEqual(resolveKamiModelRoute({ provider: "dsh", model: "session" }), { provider: "dsh", model: "session" });
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("工作台模型状态区分 Kami 任务模型与 DSH 会话模型，保存跟随用户动作并持久化", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kami-model-route-workbench-"));
  const described = [];
  const adapter = modelAdapter();
  adapter.describe = async (route) => {
    described.push(route);
    if (!route?.provider || !route?.model) throw new Error("请先在 DSH 中配置并选择可用模型");
    if (route.model === "missing-model") throw new Error("模型不存在");
    return { provider: route.provider, model: route.model, reasoningEffort: route.reasoningEffort, maxTokens: 32000, source: "dsh" };
  };
  let workbench = await createWorkbench({ dataDirectory: directory, modelAdapter: adapter });
  const sessionRoute = { provider: "dsh", model: "session-model", reasoningEffort: "high" };
  const context = { human: true, modelRoute: sessionRoute, sessionModelRoute: sessionRoute };
  try {
    const initial = await workbench.perform({ action: "model" }, context);
    assert.equal(initial.routeSource, "session");
    assert.equal(initial.kami, null);
    assert.equal(initial.provider, "dsh");
    assert.deepEqual(initial.session, { provider: "dsh", model: "session-model", reasoningEffort: "high", maxTokens: 32000, source: "dsh" });
    await assert.rejects(workbench.perform({ action: "model-route", route: { provider: "custom", model: "kami-model" } }, { ...context, human: false }), /用户在工作台设置/);
    await assert.rejects(workbench.perform({ action: "model-route", route: { provider: "custom", model: "missing-model" } }, context), /模型不存在/);
    assert.equal(readKamiModelRoute(), null, "DSH 解析失败的模型不写入 Kami 设置");

    const saved = await workbench.perform({ action: "model-route", route: { provider: "custom", model: "kami-model", reasoningEffort: "max" } }, context);
    assert.equal(saved.routeSource, "kami");
    assert.deepEqual(saved.kami, { provider: "custom", model: "kami-model", reasoningEffort: "max" });
    assert.equal(saved.provider, "custom");
    assert.equal(saved.maxTokens, 32000);
    assert.equal(saved.session.provider, "dsh");
    assert.ok(described.some((route) => route.provider === "custom" && route.model === "kami-model"), "保存前先让 DSH 解析所选模型");

    await workbench.close();
    workbench = await createWorkbench({ dataDirectory: directory, modelAdapter: adapter });
    const reopened = await workbench.perform({ action: "model" }, context);
    assert.equal(reopened.routeSource, "kami");
    assert.equal(reopened.kami.model, "kami-model");

    const cleared = await workbench.perform({ action: "model-route", route: null }, context);
    assert.equal(cleared.routeSource, "session");
    assert.equal(cleared.kami, null);
    assert.equal(cleared.provider, "dsh");
    assert.equal(readKamiModelRoute(), null);
  } finally {
    await workbench.close();
    await rm(directory, { recursive: true, force: true });
  }
});
