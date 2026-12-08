import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkbench } from "../dsh/workbench.mjs";
import { listLearningTrajectories, listTranslationSkills, saveLearningTrajectory, saveTranslationSkill } from "../src/store.mjs";


function proposalAdapter() {
  return async (messages) => {
    const text = JSON.stringify(messages);
    (globalThis.__proposalMessages ||= []).push(text);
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
    assert.ok(result.skill.metadata.screening.focus, "快筛应带上失败案例修复统计");
    assert.ok(result.skill.metadata.screening.focus.cases > 0);
    const proposalText = (globalThis.__proposalMessages || []).join("\n");
    assert.match(proposalText, /失败案例|focusCases/u, "提议提示词应包含训练失败案例");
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

async function waitProposalJob(workbench, jobId) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const { job } = await workbench.invoke({ path: `/api/learning/skills/generate-jobs/${jobId}`, method: "GET" }, { human: true });
    if (["completed", "failed"].includes(job.status)) return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("候选生成任务没有在 30 秒内结束");
}

test("生成候选改为后台任务：轮询完成后才落库，重复提交复用同一个任务", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kami-proposal-job-"));
  const { workbench, scope, champion, trajectories } = await setup(directory);
  try {
    const started = await workbench.invoke({ path: "/api/learning/skills/generate", method: "POST", body: scope }, { human: true });
    assert.ok(started.job?.id, "生成接口应立即返回任务号");
    assert.ok(["queued", "running"].includes(started.job.status));
    const again = await workbench.invoke({ path: "/api/learning/skills/generate", method: "POST", body: scope }, { human: true });
    assert.equal(again.job.id, started.job.id, "同一范围正在生成时不重复排队");
    const job = await waitProposalJob(workbench, started.job.id);
    assert.equal(job.status, "completed", job.error?.message);
    assert.equal(job.stage, "completed");
    assert.ok(job.result?.skill?.id);
    assert.equal(job.result.skill.parentId, champion.id);
    const saved = await listTranslationSkills({ ...scope, limit: 50 });
    assert.equal(saved.filter((item) => item.status === "challenger").length, 1);
  } finally {
    await workbench.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("模型余额不足时生成任务失败，并给出中文提示", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kami-proposal-job-fail-"));
  await mkdir(directory, { recursive: true });
  const modelAdapter = async (messages, options) => {
    if (options?.requestLabel === "翻译技能复盘") {
      const { trajectories } = JSON.parse(messages.at(-1).content);
      return { content: JSON.stringify({ name: "候选", reason: "测试", strategyPatch: { prompting: { additionalRules: ["按上下文判断指代"] } }, evidenceIds: trajectories.map((item) => item.id) }) };
    }
    throw new Error("Insufficient Balance (request_id: test)");
  };
  const workbench = await createWorkbench({ dataDirectory: join(directory, "data"), modelAdapter });
  const { project } = await workbench.invoke({ path: "/api/projects", method: "POST", body: { name: "余额不足" } }, { human: true });
  const scope = { locale: "zh-CN", project: project.id, contentType: "dialogue", domain: "game" };
  try {
    await saveTranslationSkill({ ...scope, name: "生效版本", status: "champion", version: 1, strategy: {} });
    for (let index = 0; index < 6; index += 1) {
      const trajectory = await saveLearningTrajectory({ ...scope, id: `t-${index}`, source: `原文${index}`, initialTranslation: `机器${index}`, finalTranslation: `人工译文${index}`, status: "completed", contextPack: { entryKey: `CTX_${index}` }, assetRefs: {}, events: [] });
      const { updateLearningTrajectory } = await import("../src/store.mjs");
      await updateLearningTrajectory(trajectory.id, { humanDecision: { accepted: true, finalTranslation: `人工译文${index}` } });
    }
    const started = await workbench.invoke({ path: "/api/learning/skills/generate", method: "POST", body: scope }, { human: true });
    const job = await waitProposalJob(workbench, started.job.id);
    assert.equal(job.status, "failed");
    assert.match(job.error.message, /余额不足/);
    assert.doesNotMatch(job.error.message, /Insufficient Balance/);
  } finally {
    await workbench.close();
    await rm(directory, { recursive: true, force: true });
  }
});
