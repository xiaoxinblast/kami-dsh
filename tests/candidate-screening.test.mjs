import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkbench } from "../dsh/workbench.mjs";
import { listLearningTrajectories, saveLearningTrajectory, saveTranslationSkill } from "../src/store.mjs";

function proposalAdapter() {
  return async (messages) => {
    const text = JSON.stringify(messages);
    if (text.includes("翻译流程改进员") || text.includes("候选翻译技能补丁")) {
      return { content: JSON.stringify({
        name: "快筛测试候选",
        reason: "测试补丁",
        strategyPatch: { prompting: { additionalRules: ["按上下文判断指代，不确定时保留歧义"] } },
        evidenceIds: ["t-0"]
      }) };
    }
    return { content: "译文" };
  };
}

async function setup(directory) {
  await mkdir(directory, { recursive: true });
  const workbench = await createWorkbench({ dataDirectory: join(directory, "data"), modelAdapter: proposalAdapter() });
  const { project } = await workbench.invoke({ path: "/api/projects", method: "POST", body: { name: "快筛测试" } }, { human: true });
  const scope = { locale: "zh-CN", project: project.id, contentType: "dialogue", domain: "game" };
  const champion = await saveTranslationSkill({ ...scope, name: "生效版本", status: "champion", version: 1, strategy: {} });
  for (let index = 0; index < 6; index += 1) {
    const trajectory = await saveLearningTrajectory({
      ...scope,
      id: `t-${index}`,
      source: `原文${index}`,
      initialTranslation: `机器${index}`,
      finalTranslation: `人工译文${index}`,
      status: "completed",
      contextPack: { entryKey: `CTX_${index}` },
      assetRefs: { entryId: String(index) },
      events: []
    });
    const { updateLearningTrajectory } = await import("../src/store.mjs");
    await updateLearningTrajectory(trajectory.id, { humanDecision: { accepted: true, finalTranslation: `人工译文${index}` } });
  }
  const trajectories = await listLearningTrajectories({ ...scope, limit: 100 });
  return { workbench, project, scope, champion, trajectories };
}

test("多方向候选生成后先快筛，只把通过的一个落库", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kami-candidate-screening-"));
  const { workbench, scope, champion, trajectories } = await setup(directory);
  try {
    const { proposeBestChallenger } = await import("../server.mjs");
    const result = await proposeBestChallenger({ scope, champion, trajectories, resolveLayouts: async () => ({}) });
    assert.ok(result.skill?.id);
    assert.equal(result.skill.parentId, champion.id);
    assert.equal(result.skill.status, "challenger");
    assert.deepEqual(result.skill.strategy.prompting.additionalRules, ["按上下文判断指代，不确定时保留歧义"]);
    assert.equal(result.screening.candidates.length, 3, "默认按三个方向各生成一个候选");
    assert.ok(result.screening.chosen);
    assert.equal(result.skill.metadata.screening.cases, 6);
    assert.ok(result.skill.metadata.proposalDirection?.id);
  } finally {
    await workbench.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("三个方向的候选都明显更差时快筛全部淘汰，不落库、不进入完整评测", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kami-candidate-screening-reject-"));
  await mkdir(directory, { recursive: true });
  const modelAdapter = async (messages) => {
    const text = JSON.stringify(messages);
    if (text.includes("翻译流程改进员") || text.includes("候选翻译技能补丁")) {
      return { content: JSON.stringify({ name: "差候选", reason: "测试", strategyPatch: { prompting: { additionalRules: ["按上下文判断指代，不确定时保留歧义"] } }, evidenceIds: ["t-0"] }) };
    }
    if (text.includes("按上下文判断指代")) return { content: "完全错误的译文" };
    const index = /原文(\d+)/u.exec(text)?.[1] || "0";
    return { content: `人工译文${index}` };
  };
  const workbench = await createWorkbench({ dataDirectory: join(directory, "data"), modelAdapter });
  const { project } = await workbench.invoke({ path: "/api/projects", method: "POST", body: { name: "快筛淘汰" } }, { human: true });
  const scope = { locale: "zh-CN", project: project.id, contentType: "dialogue", domain: "game" };
  try {
    const champion = await saveTranslationSkill({ ...scope, name: "生效版本", status: "champion", version: 1, strategy: {} });
    for (let index = 0; index < 6; index += 1) {
      const trajectory = await saveLearningTrajectory({ ...scope, id: `t-${index}`, source: `原文${index}`, initialTranslation: `机器${index}`, finalTranslation: `人工译文${index}`, status: "completed", contextPack: { entryKey: `CTX_${index}` }, assetRefs: {}, events: [] });
      const { updateLearningTrajectory } = await import("../src/store.mjs");
      await updateLearningTrajectory(trajectory.id, { humanDecision: { accepted: true, finalTranslation: `人工译文${index}` } });
    }
    const trajectories = await listLearningTrajectories({ ...scope, limit: 100 });
    const { proposeBestChallenger } = await import("../server.mjs");
    await assert.rejects(
      () => proposeBestChallenger({ scope, champion, trajectories, resolveLayouts: async () => ({}) }),
      /候选快筛未通过/
    );
    const { listTranslationSkills } = await import("../src/store.mjs");
    const skills = await listTranslationSkills({ ...scope, limit: 50 });
    assert.equal(skills.filter((item) => item.status === "challenger").length, 0, "被快筛淘汰的候选不应落库");
  } finally {
    await workbench.close();
    await rm(directory, { recursive: true, force: true });
  }
});
