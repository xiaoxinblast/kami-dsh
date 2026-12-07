import { mkdir, readFile, writeFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * 参考资料目录：每份资料一句话用途（仿 skill 的 description）。
 *
 * 关联资料后后台扫一遍，翻译时只把「文件名 + 用途 + 是否含排版规格」交给模型，
 * 模型据此决定读哪份，而不是凭文件名猜或把整批资料逐份查一遍。
 * 缓存按 path+hash 失效，正文变更才重扫。
 */
export function createReferenceCatalog({ dataDirectory, describe, readText, layoutHint }) {
  const fileOf = (projectId) => join(dataDirectory, "runtime", "reference-catalog", `${projectId}.json`);
  // 缓存带文件的 mtime/size：Agent 或外部工具直接改写目录文件后，下一次读取就能生效，
  // 不必等重启进程（之前按 projectId 永久缓存，写文件后接口仍返回空）。
  const cache = new Map();

  async function load(projectId) {
    const key = String(projectId || "");
    const file = fileOf(key);
    let info = null;
    try { info = await stat(file); } catch (error) { if (error.code !== "ENOENT") throw error; }
    const cached = cache.get(key);
    if (cached && info && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.record;
    let record = { version: 1, projectId: key, items: {} };
    if (info) {
      try {
        const saved = JSON.parse(await readFile(file, "utf8"));
        if (saved?.version === 1 && saved.projectId === key && saved.items) record = saved;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    cache.set(key, { record, mtimeMs: info?.mtimeMs || 0, size: info?.size || 0 });
    return record;
  }

  async function save(record) {
    const file = fileOf(record.projectId);
    await mkdir(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(record));
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
    const info = await stat(file).catch(() => null);
    cache.set(record.projectId, { record, mtimeMs: info?.mtimeMs || 0, size: info?.size || 0 });
  }

  /** 已缓存的目录条目：path → {summary, layout, hash}。 */
  async function entries(projectId) {
    const record = await load(projectId);
    return new Map(Object.entries(record.items || {}));
  }

  /** 列出仍缺失或正文已变更的来源。 */
  async function pending(projectId, files = []) {
    const known = await entries(projectId);
    return files.filter((item) => {
      const saved = known.get(item.path);
      return !saved || saved.hash !== item.hash;
    });
  }

  /**
   * Agent 已用标准工具读过原件并给出用途时，直接落库。
   * 这是资料目录的主路径：读取由 Agent 负责（read/bash/office 等），这里只负责保存。
   */
  async function upsert(projectId, items = []) {
    const record = await load(projectId);
    let saved = 0;
    for (const item of items) {
      const path = String(item?.path || "").trim();
      const hash = String(item?.hash || "").trim();
      const summary = String(item?.summary || "").trim();
      if (!path || !hash || !summary) continue;
      record.items[path] = {
        path,
        name: String(item.name || path),
        hash,
        summary,
        layout: item.layout === true,
        updatedAt: new Date().toISOString()
      };
      saved += 1;
    }
    if (saved) {
      record.lastScan = { at: new Date().toISOString(), requested: items.length, scanned: saved, failed: 0, failures: [], by: "agent" };
      await save(record);
    }
    return { saved };
  }

  /** 扫描一组资料：并发 3，逐份生成一句话用途；单份失败只记录，不中断整批。 */
  async function scan(projectId, files = [], { onProgress = null, concurrency = 3 } = {}) {
    const record = await load(projectId);
    const todo = await pending(projectId, files);
    const summary = { scanned: 0, failed: 0, failures: [] };
    if (!todo.length) return summary;
    let cursor = 0;
    const worker = async () => {
      while (cursor < todo.length) {
        const item = todo[cursor++];
        try {
          const text = typeof item.text === "string" && item.text.trim() ? item.text : await readText?.(item.path);
          if (!text || !String(text).trim()) throw new Error("没有可读正文");
          // describe 可返回字符串（只有用途）或 {summary, layout}（用途 + 是否含排版规格）。
          const described = await describe({ name: item.name || item.path, kind: item.kind || "", text });
          const describedSummary = typeof described === "string" ? described : String(described?.summary || "");
          const decided = typeof described === "object" && described && described.layout !== undefined ? Boolean(described.layout) : undefined;
          if (!describedSummary.trim()) throw new Error("没有生成资料用途");
          record.items[item.path] = {
            path: item.path,
            name: item.name || item.path,
            hash: item.hash,
            summary: describedSummary.trim(),
            layout: decided !== undefined ? decided
              : (item.layout !== undefined ? Boolean(item.layout) : (layoutHint ? Boolean(await layoutHint({ path: item.path, text })) : false)),
            updatedAt: new Date().toISOString()
          };
          summary.scanned += 1;
        } catch (error) {
          summary.failed += 1;
          summary.failures.push({ path: item.path, error: String(error.message || error) });
        }
        onProgress?.(summary, todo.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
    record.lastScan = { at: new Date().toISOString(), requested: files.length, ...summary, failures: summary.failures.slice(0, 20) };
    await save(record);
    return summary;
  }

  return { entries, pending, scan, upsert, load };
}
