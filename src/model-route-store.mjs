/**
 * Kami 任务模型的路由选择。
 *
 * 默认不存任何东西：Kami 的所有模型调用跟随当前 DSH 会话模型。用户在工作台
 * 明确选择后，这里只替换 Kami 自己的翻译、语境分析、QA 和学习评测等调用，
 * 不改 DSH 会话与 Agent 的模型。只保存 provider / model / reasoningEffort，
 * 模型 Key 仍由 DSH 管理，不落盘。
 *
 * 与 settings.json 一样是机器级运行时配置，不是项目语言资产。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeOptions } from "./runtime-context.mjs";

const PROJECT_ROOT = fileURLToPath(new URL("../", import.meta.url));

function routePath() {
  const directory = runtimeOptions().dataDirectory ? join(runtimeOptions().dataDirectory, "runtime") : process.env.KAMI_PROVIDER_DIRECTORY || join(PROJECT_ROOT, "data", "runtime");
  return join(directory, "model-route.json");
}

const text = (value) => typeof value === "string" && value.trim() ? value.trim() : "";

/** 没有单独选择时返回 null，调用方回退到 DSH 会话模型。 */
export function readKamiModelRoute() {
  const path = routePath();
  if (!existsSync(path)) return null;
  let stored;
  try { stored = JSON.parse(readFileSync(path, "utf8")); }
  catch { return null; }
  const provider = text(stored?.provider), model = text(stored?.model);
  if (!provider || !model) return null;
  const reasoningEffort = text(stored.reasoningEffort);
  return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) };
}

export function saveKamiModelRoute(route) {
  const provider = text(route?.provider), model = text(route?.model);
  if (!provider || !model) throw new Error("Kami 任务模型需要提供商和模型");
  const reasoningEffort = text(route.reasoningEffort);
  const path = routePath();
  mkdirSync(dirname(path), { recursive: true });
  // 原子替换：写到一半崩溃时保留上一次的完整选择。
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }, null, 2)}\n`);
  renameSync(temporary, path);
  return readKamiModelRoute();
}

export function clearKamiModelRoute() {
  try { rmSync(routePath()); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  return null;
}

/** 有独立选择时优先；否则返回调用方给出的 DSH 会话路由。 */
export function resolveKamiModelRoute(sessionRoute) {
  return readKamiModelRoute() || sessionRoute;
}
