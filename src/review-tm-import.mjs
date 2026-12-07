/**
 * memoQ 审校终稿 → 主 TM + 学习轨迹的匹配规划。
 *
 * 与"关联人工终稿"不同：这里不绑定单个批次文件，而是对整个项目的学习轨迹池
 * 匹配。文件合并/拆分、文件名不同都不影响：优先用 memoQ 的稳定条目身份
 * x-mmq-context（学习轨迹里的 contextPack.entryKey），其次用唯一原文。
 *
 * 纯函数，不读写存储，方便单测和"预演"接口复用。
 */

/** memoQ 已审校确认的条目状态。只有这些状态才会被当作人工终稿。 */
export const CONFIRMED_REVIEW_STATUSES = Object.freeze([
  "reviewer1confirmed",
  "reviewer2confirmed",
  "reviewer3confirmed",
  "manuallyconfirmed",
  "proofread",
  "approved"
]);

export function isConfirmedReviewStatus(status) {
  return CONFIRMED_REVIEW_STATUSES.includes(String(status || "").trim().toLowerCase());
}

function text(value) {
  return String(value ?? "").trim();
}

function sourceKey(value) {
  return text(value).replace(/\s+/gu, " ");
}

function trajectoryKey(trajectory) {
  const pack = trajectory?.contextPack && typeof trajectory.contextPack === "object" ? trajectory.contextPack : {};
  const refs = trajectory?.assetRefs && typeof trajectory.assetRefs === "object" ? trajectory.assetRefs : {};
  return text(pack.entryKey || refs.entryKey);
}

/**
 * 规划一次导入：返回每条已确认审校条目的去向（自动匹配 / 歧义 / 未匹配）。
 * 未确认状态（machine / pretranslated / 空）默认跳过，不能当人工终稿。
 */
export function planReviewTmImport({ files = [], trajectories = [], includeUnconfirmed = false, unlabeledAreConfirmed = false } = {}) {
  const byEntryKey = new Map();
  const bySource = new Map();
  for (const trajectory of Array.isArray(trajectories) ? trajectories : []) {
    if (!trajectory?.id) continue;
    const entryKey = trajectoryKey(trajectory);
    const source = sourceKey(trajectory.source);
    if (!entryKey && !source) continue;
    if (entryKey) byEntryKey.set(entryKey, [...(byEntryKey.get(entryKey) || []), trajectory]);
    if (source) bySource.set(source, [...(bySource.get(source) || []), trajectory]);
  }

  const claimed = new Set();
  const entries = [];
  const matched = [];
  const ambiguous = [];
  const unmatched = [];
  let scanned = 0;
  let skippedUnconfirmed = 0;
  let strong = 0;
  let medium = 0;
  let unchanged = 0;

  for (const file of Array.isArray(files) ? files : []) {
    const filename = text(file?.filename || file?.path);
    for (const pair of Array.isArray(file?.pairs) ? file.pairs : []) {
      const source = text(pair?.source);
      const target = text(pair?.target);
      if (!source || !target) continue;
      scanned += 1;
      const status = text(pair?.status);
      // 用户约定：进入主 TM 库的文件默认是人工审校稿，普通 XLIFF 没有 mq:status
      // 时按人工确认处理；但明确标成机器稿/未确认的状态仍然跳过。
      const confirmed = isConfirmedReviewStatus(status)
        || (unlabeledAreConfirmed && !status)
        || includeUnconfirmed;
      if (!confirmed) {
        skippedUnconfirmed += 1;
        continue;
      }
      const entry = {
        filename,
        source,
        target,
        entryKey: text(pair?.entryKey),
        entryId: text(pair?.entryId),
        method: "",
        trajectory: null,
        unchanged: false
      };
      const scoped = entry.entryKey ? byEntryKey.get(entry.entryKey) : null;
      let trajectory = scoped?.length === 1 ? scoped[0] : null;
      if (trajectory) {
        entry.method = "entry_key";
      } else {
        const candidates = bySource.get(sourceKey(source)) || [];
        if (candidates.length === 1) {
          trajectory = candidates[0];
          entry.method = "unique_source";
        } else if (candidates.length > 1) {
          ambiguous.push({ ...entry, candidates: candidates.length, reason: "同一原文在项目学习轨迹里出现多次，需要人工确认" });
          entries.push(entry);
          continue;
        } else {
          unmatched.push({ ...entry, reason: "项目学习轨迹里没有这条原文" });
          entries.push(entry);
          continue;
        }
      }
      if (claimed.has(trajectory.id)) {
        ambiguous.push({ ...entry, candidates: 1, reason: "同一学习轨迹被多份终稿重复指向" });
        entries.push(entry);
        continue;
      }
      claimed.add(trajectory.id);
      entry.trajectory = trajectory;
      entry.unchanged = trajectory.humanDecision?.accepted === true
        && text(trajectory.humanDecision?.finalTranslation || trajectory.finalTranslation) === target;
      if (entry.method === "entry_key") strong += 1;
      else medium += 1;
      if (entry.unchanged) unchanged += 1;
      matched.push(entry);
      entries.push(entry);
    }
  }

  return {
    files: (Array.isArray(files) ? files : []).map((file) => ({
      filename: text(file?.filename || file?.path),
      pairs: Array.isArray(file?.pairs) ? file.pairs.length : 0
    })),
    scanned,
    entries,
    matched,
    ambiguous,
    unmatched,
    strong,
    medium,
    unchanged,
    skippedUnconfirmed
  };
}

/** 统一的报告字段，预演与正式导入共用，避免两边口径不一致。 */
export function summarizeReviewTmPlan(plan) {
  return {
    files: plan.files.length,
    scanned: plan.scanned,
    entries: plan.entries.length,
    matched: plan.matched.length,
    strong: plan.strong,
    medium: plan.medium,
    unchanged: plan.unchanged,
    ambiguous: plan.ambiguous.length,
    unmatched: plan.unmatched.length,
    skippedUnconfirmed: plan.skippedUnconfirmed,
    ambiguousItems: plan.ambiguous.slice(0, 30).map((item) => ({ filename: item.filename, source: item.source, reason: item.reason })),
    unmatchedItems: plan.unmatched.slice(0, 30).map((item) => ({ filename: item.filename, source: item.source, reason: item.reason }))
  };
}
