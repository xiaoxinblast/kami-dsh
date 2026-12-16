import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withRuntimeCall } from "../src/runtime-context.mjs";
import { readModelUsageLog, recordModelUsage, summarizeModelUsageLog } from "../src/model-usage-log.mjs";

test("用量流水只记数字和标签，未上报不当作零，命中率只用同时上报的调用", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kami-model-usage-"));
  try {
    await withRuntimeCall({ dataDirectory: directory }, () => {
      recordModelUsage({ label: "校对", provider: "p", model: "m1", usage: { inputTokens: 100, outputTokens: 10, cacheHitTokens: 80, cacheMissTokens: 20 } });
      recordModelUsage({ label: "校对", provider: "p", model: "m1", usage: null, status: "failed" });
      recordModelUsage({ label: "翻译", provider: "p", model: "m1", usage: { inputTokens: 40, outputTokens: 8, cacheHitTokens: 0, cacheMissTokens: 40 } });
      recordModelUsage({ label: "AIQA", provider: "p", model: "m2", usage: { inputTokens: 30, outputTokens: 5, cacheHitTokens: null, cacheMissTokens: null } });
    });
    const rows = await withRuntimeCall({ dataDirectory: directory }, () => readModelUsageLog());
    assert.equal(rows.length, 4);
    assert.deepEqual(Object.keys(rows[0]).sort(), ["attempt", "durationMs", "label", "model", "provider", "reasoningEffort", "status", "ts", "usage"].sort());
    const summaries = summarizeModelUsageLog(rows);
    const proofread = summaries.find(row => row.label === "校对");
    assert.deepEqual({ calls: proofread.calls, reportedCalls: proofread.reportedCalls, cacheReportedCalls: proofread.cacheReportedCalls, inputTokens: proofread.inputTokens, cacheHitTokens: proofread.cacheHitTokens, hitRate: proofread.hitRate }, { calls: 2, reportedCalls: 1, cacheReportedCalls: 1, inputTokens: 100, cacheHitTokens: 80, hitRate: 0.8 });
    const translated = summaries.find(row => row.label === "翻译");
    assert.equal(translated.cacheHitTokens, 0, "明确返回 0 要保留为零");
    assert.equal(translated.hitRate, 0);
    const unreported = summaries.find(row => row.label === "AIQA");
    assert.equal(unreported.cacheHitTokens, null);
    assert.equal(unreported.hitRate, null);
    const raw = await readFile(join(directory, "runtime", "logs", "kami-usage.jsonl"), "utf8");
    assert.equal(raw.includes("prompt"), false);
    assert.equal(raw.includes("source"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
