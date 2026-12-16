import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resultCacheKey, reuseResult } from "../src/result-cache.mjs";
import { withRuntimeCall } from "../src/runtime-context.mjs";

test("相同输入的成功结果只算一次，强制重算、换输入和失败都不会误用旧值", async () => {
  const directory = mkdtempSync(join(tmpdir(), "kami-result-cache-"));
  try {
    await withRuntimeCall({ dataDirectory: directory }, async () => {
      const keyA = resultCacheKey({ prompt: "v1", input: ["甲", "乙"] });
      const keyB = resultCacheKey({ prompt: "v1", input: ["甲", "丙"] });
      assert.notEqual(keyA, keyB);
      let calls = 0;
      const compute = async () => ({ answer: "第一次结果", call: ++calls });
      const first = await reuseResult("unit-test", keyA, compute);
      assert.equal(first.reused, false);
      assert.equal(first.value.call, 1);
      const second = await reuseResult("unit-test", keyA, compute);
      assert.equal(second.reused, true);
      assert.deepEqual(second.value, first.value);
      assert.equal(calls, 1, "命中时不能再调用模型或计算函数");
      const changed = await reuseResult("unit-test", keyB, compute);
      assert.equal(changed.reused, false);
      assert.equal(changed.value.call, 2);
      const forced = await reuseResult("unit-test", keyA, compute, { force: true });
      assert.equal(forced.reused, false);
      assert.equal(forced.value.call, 3);
      const afterForce = await reuseResult("unit-test", keyA, compute);
      assert.equal(afterForce.value.call, 3, "强制重算的新结果应覆盖旧结果");

      const failedKey = resultCacheKey({ input: "会失败" });
      await assert.rejects(reuseResult("unit-test", failedKey, async () => { throw new Error("模型不可用"); }), /模型不可用/);
      const retried = await reuseResult("unit-test", failedKey, async () => ({ ok: true }));
      assert.equal(retried.value.ok, true, "失败结果不能写入缓存");
      const absentKey = resultCacheKey({ input: "没回答" });
      assert.equal((await reuseResult("unit-test", absentKey, async () => undefined)).reused, false);
      assert.equal((await reuseResult("unit-test", absentKey, async () => ({ ok: true }))).reused, false, "undefined 不算可复用结果");
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
