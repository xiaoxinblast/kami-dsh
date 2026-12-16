import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeOptions } from "./runtime-context.mjs";

const PROJECT_ROOT = fileURLToPath(new URL("../", import.meta.url));
const ENTRY_VERSION = 1;
const DEFAULT_MAX_ENTRIES = 2_000;

function cacheDirectory(namespace) {
  const name = String(namespace || "");
  if (!/^[a-z0-9][a-z0-9-]*$/u.test(name)) throw new Error("结果缓存命名空间无效");
  const dataDirectory = runtimeOptions().dataDirectory || process.env.KAMI_DATA_DIR || join(PROJECT_ROOT, "data");
  return join(dataDirectory, "runtime", "result-cache", name);
}

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => canonical(item === undefined ? null : item)).join(",")}]`;
  const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}

/** 只由模型实际看到的内容、模型身份和提示词版本等生成稳定指纹。 */
export function resultCacheKey(input) {
  return createHash("sha256").update(canonical(input)).digest("hex");
}

function entryPath(namespace, key) {
  if (!/^[a-f0-9]{64}$/u.test(String(key || ""))) throw new Error("结果缓存键无效");
  return join(cacheDirectory(namespace), `${key}.json`);
}

function readCached(namespace, key, hash) {
  try {
    const path = entryPath(namespace, key);
    if (!existsSync(path)) return { hit: false };
    const entry = JSON.parse(readFileSync(path, "utf8"));
    if (entry?.version !== ENTRY_VERSION || entry?.key !== hash || !Object.hasOwn(entry, "value")) return { hit: false };
    return { hit: true, value: entry.value };
  } catch {
    return { hit: false };
  }
}

function prune(directory, maxEntries) {
  const files = readdirSync(directory).filter(name => name.endsWith(".json")).map(name => {
    const path = join(directory, name);
    try { return { path, mtimeMs: statSync(path).mtimeMs }; } catch { return null; }
  }).filter(Boolean).sort((left, right) => right.mtimeMs - left.mtimeMs);
  for (const file of files.slice(Math.max(1, maxEntries))) {
    try { unlinkSync(file.path); } catch { /* 清理失败只多占一点本机空间。 */ }
  }
}

function writeCached(namespace, key, hash, createdAt, value, maxEntries) {
  try {
    const path = entryPath(namespace, key);
    const directory = cacheDirectory(namespace);
    mkdirSync(directory, { recursive: true });
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify({ version: ENTRY_VERSION, key: hash, createdAt, value }), "utf8");
    renameSync(temporary, path);
    prune(directory, maxEntries);
    return true;
  } catch {
    // 派生结果缓存写不进去不能影响业务；下次重新计算即可。
    return false;
  }
}

/**
 * 相同输入和模型已经成功产出过结果时直接复用，不再调用模型。
 * 生产函数抛错或返回 undefined 都不写缓存；force 只跳过读取，成功后会用新结果覆盖旧值。
 */
export async function reuseResult(namespace, key, compute, { force = false, maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
  if (typeof compute !== "function") throw new TypeError("结果缓存需要计算函数");
  if (!force) {
    const cached = readCached(namespace, key, key);
    if (cached.hit) return { value: cached.value, reused: true };
  }
  const value = await compute();
  if (value !== undefined) writeCached(namespace, key, key, new Date().toISOString(), value, maxEntries);
  return { value, reused: false };
}
