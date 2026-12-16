import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { tokenCounts } from "./performance.mjs";
import { runtimeOptions } from "./runtime-context.mjs";

/** 只记数字和标签的本机流水；单个文件写满就轮转一份，避免长期运行占满磁盘。 */
export const MODEL_USAGE_MAX_BYTES = 16 * 1024 * 1024;

function usageFile() {
  const directory = runtimeOptions().dataDirectory;
  return directory ? join(directory, "runtime", "logs", "kami-usage.jsonl") : null;
}

function rotateIfNeeded(file) {
  if (!existsSync(file) || statSync(file).size <= MODEL_USAGE_MAX_BYTES) return;
  const previous = `${file}.1`;
  if (existsSync(previous)) rmSync(previous, { force: true });
  renameSync(file, previous);
}

/** 记录一次模型尝试的用量。没有数据目录（独立工具或单测）时不落盘。 */
export function recordModelUsage({ label = "模型调用", task = "", provider = "", model = "", reasoningEffort = "", attempt = 1, status = "completed", durationMs = 0, usage = null, ts = new Date().toISOString() } = {}) {
  const file = usageFile();
  if (!file) return null;
  const record = {
    ts,
    label: String(label).slice(0, 120),
    ...(task ? { task: String(task).slice(0, 40) } : {}),
    provider: String(provider || ""),
    model: String(model || ""),
    reasoningEffort: String(reasoningEffort || ""),
    attempt: Number.isSafeInteger(attempt) && attempt > 0 ? attempt : 1,
    status,
    durationMs: Math.max(0, Number(durationMs) || 0),
    usage: tokenCounts(usage?.inputTokens, usage?.outputTokens, usage?.cacheHitTokens, usage?.cacheMissTokens)
  };
  try {
    mkdirSync(dirname(file), { recursive: true });
    rotateIfNeeded(file);
    appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
    return record;
  } catch {
    // 统计写不进去不能影响正在进行的模型调用。
    return null;
  }
}

/** 按时间读取本机流水；损坏行跳过，旧的一份轮转文件排在当前文件前。 */
export function readModelUsageLog({ since = "" } = {}) {
  const file = usageFile();
  if (!file) return [];
  const rows = [];
  for (const path of [`${file}.1`, file]) {
    if (!existsSync(path)) continue;
    let lines = [];
    try { lines = readFileSync(path, "utf8").split("\n").filter(Boolean); } catch { continue; }
    for (const line of lines) {
      try {
        const row = JSON.parse(line);
        if (row?.ts && (!since || row.ts >= since)) rows.push(row);
      } catch {
        // 写到一半的行跳过。
      }
    }
  }
  return rows;
}

/**
 * 按工序和实际模型汇总。未上报的用量不计为 0：
 * 只有确实有非负整数的记录才计入总数；hitRate 的分子和分母使用同一批同时上报了
 * 总输入与命中量的调用，并保留上报覆盖率供判断。
 */
export function summarizeModelUsageLog(rows = []) {
  const groups = new Map();
  for (const row of rows) {
    const label = String(row.label || "模型调用");
    const provider = String(row.provider || "");
    const model = String(row.model || "");
    const key = `${label}\0${provider}\0${model}`;
    if (!groups.has(key)) groups.set(key, { label, provider, model, rows: [] });
    groups.get(key).rows.push(row);
  }
  const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const sum = (items, field) => items.length && items.every(item => count(item?.[field]) !== null) ? items.reduce((total, item) => total + item[field], 0) : null;
  return [...groups.values()].map(({ label, provider, model, rows: items }) => {
    const reported = items.filter(item => count(item?.usage?.inputTokens) !== null);
    const cacheReported = items.filter(item => count(item?.usage?.inputTokens) !== null && count(item?.usage?.cacheHitTokens) !== null);
    const cacheMissReported = items.filter(item => count(item?.usage?.cacheMissTokens) !== null);
    const cacheHitTokens = cacheReported.length ? sum(cacheReported.map(item => item.usage), "cacheHitTokens") : null;
    const cacheInput = cacheReported.length ? sum(cacheReported.map(item => item.usage), "inputTokens") : null;
    return {
      label, provider, model,
      calls: items.length,
      reportedCalls: reported.length,
      cacheReportedCalls: cacheReported.length,
      inputTokens: reported.length ? sum(reported.map(item => item.usage), "inputTokens") : null,
      outputTokens: reported.length ? sum(reported.map(item => item.usage), "outputTokens") : null,
      cacheHitTokens,
      cacheMissTokens: cacheMissReported.length ? sum(cacheMissReported.map(item => item.usage), "cacheMissTokens") : null,
      hitRate: cacheInput > 0 && cacheHitTokens !== null ? cacheHitTokens / cacheInput : null
    };
  }).sort((left, right) => (right.cacheMissTokens ?? -1) - (left.cacheMissTokens ?? -1) || right.calls - left.calls);
}
