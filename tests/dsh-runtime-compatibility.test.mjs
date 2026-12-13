import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const supportedVersions = ["0.3.0-rc.1", "0.3.0-rc.2", "0.3.0-rc.99", "0.3.0"];
const compatibilityRange = ">=0.3.0-rc.1 <0.3.1-0";

const bootModule = process.env.DSH_TEST_LLM_MODULE && new URL("../../dsh-app-boot/lib/index.js", process.env.DSH_TEST_LLM_MODULE);

test("DSH startup enforces the bounded patch window without a version exemption", { skip: !bootModule || !existsSync(bootModule) }, async (t) => {
  const { evaluatePluginCompatibility } = await import(bootModule);
  if (!evaluatePluginCompatibility) return t.skip("This SDK predates the DSH startup compatibility gate");
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(evaluatePluginCompatibility(manifest), undefined, "Startup must accept the installed SDK runtime");
  const { engines, ...withoutEngine } = manifest;
  for (const version of supportedVersions) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, `Startup must accept DSH ${version}`);
    assert.equal(evaluatePluginCompatibility(withoutEngine, {}, version), undefined, `Runtime peers must accept DSH ${version}`);
  }
  for (const version of ["0.2.2", "0.3.0-rc.0", "0.3.0-alpha.1", "0.3.1-0", "0.3.1", "0.4.0"]) {
    const issue = evaluatePluginCompatibility(manifest, {}, version);
    assert.equal(issue?.exempted, false, `Unverified DSH ${version} must not receive an exemption`);
    assert.equal(issue?.requirements["engines.dsh"], manifest.engines.dsh);
    const peerIssue = evaluatePluginCompatibility(withoutEngine, {}, version);
    assert.equal(peerIssue?.exempted, false, `Runtime peers must reject unverified DSH ${version}`);
    for (const [name, range] of Object.entries(manifest.peerDependencies)) {
      assert.equal(peerIssue?.requirements[name], range, name);
    }
  }
});

test("package and lockfile agree on the bounded DSH runtime window", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const lock = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"));
  const expected = compatibilityRange;
  assert.equal(manifest.engines.dsh, expected);
  for (const [name, range] of Object.entries(manifest.peerDependencies)) {
    assert.equal(range, expected, name);
    assert.equal(manifest.peerDependenciesMeta[name]?.optional, true, name);
  }
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[""].version, manifest.version);
  assert.deepEqual(lock.packages[""].engines, manifest.engines);
  assert.deepEqual(lock.packages[""].peerDependencies, manifest.peerDependencies);
  assert.deepEqual(lock.packages[""].peerDependenciesMeta, manifest.peerDependenciesMeta);
});

test("preset and every declared peer are shipped by the installed SDK", { skip: !bootModule || !existsSync(bootModule) }, async () => {
  const sdkModules = fileURLToPath(new URL("../../", bootModule));
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const patch = await readFile(new URL("../cordis.patch.yml", import.meta.url), "utf8");
  const referenced = new Set([...patch.matchAll(/@deepseek-ai\/[a-z0-9-]+/g)].map(([name]) => name));
  for (const name of [...referenced, ...Object.keys(manifest.peerDependencies)]) {
    assert.ok(existsSync(join(sdkModules, name.replace("@deepseek-ai/", ""), "package.json")), `${name} must ship with the installed DSH SDK`);
  }
});
