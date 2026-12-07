/**
 * 换行/字数规格表解析。
 *
 * 业界把长度约束放在文件元数据里（XLIFF 2.1 的 Size and Length Restriction 模块），
 * 而不是靠关键词扫描参考资料。这里对「文本 ID + 最大字数 + 行数 + 表示場所」这类
 * 规格表做结构化识别：只有能定位到当前条目（ID 通配匹配）的行才作为硬上限，
 * 表里没有该条目、或 ID 写成「-」的行一律不设上限，避免把整段文字硬断成几行。
 */

const ID_COLUMN = /テキスト\s*ID|文本\s*ID|text\s*id/iu;
const CHAR_COLUMN = /最大文字数|字数|文字数|max\s*chars?/iu;
const LOCALIZED_HINT = /ローカライズ|本地化|locali[sz]/iu;
const ROW_COLUMN = /最大行数|行数上限|max\s*lines/iu;
const PLACE_COLUMN = /表示場所|表示位置|画面|種別|类型|用途/iu;
const SEPARATOR = " | ";

const cache = new Map();

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function identifierPattern(textId) {
  const raw = String(textId || "").trim();
  if (!raw || raw === "-" || raw === "－" || raw === "—") return null;
  return new RegExp(`^${raw.split(/\*+/u).map(escapeRegExp).join(".*")}$`, "u");
}

/** 解析「23文字×3行」「12文字」「最多 3 行」这类单元格；无检查标记返回 null。 */
export function parseLimitCell(value) {
  const text = String(value || "").normalize("NFKC").replace(/\s+/gu, "");
  if (!text || /無し|なし|n\/a|－|-$/iu.test(text)) return null;
  const both = text.match(/(\d+)(?:文字|字符|chars?)[×xX](\d+)行/u);
  if (both) return { maxChars: Number(both[1]), maxLines: Number(both[2]) };
  const chars = text.match(/(\d+)(?:文字|字符|chars?)/iu);
  const lines = text.match(/(\d+)行/u);
  if (chars || lines) return { ...(chars ? { maxChars: Number(chars[1]) } : {}), ...(lines ? { maxLines: Number(lines[1]) } : {}) };
  return null;
}

/** 从正文里识别规格表；没有表头或没有数据行时返回空数组。 */
export function parseLayoutSpec(text, source = "") {
  const body = String(text || "");
  const key = `${source}\u0000${body.length}\u0000${body.slice(0, 64)}`;
  if (cache.has(key)) return cache.get(key);
  const lines = body.split(/\r?\n/u);
  let header = -1, idIndex = -1, charIndexes = [], rowIndex = -1, placeIndex = -1, gopIndex = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const cells = lines[index].split(SEPARATOR);
    if (cells.length < 3) continue;
    const id = cells.findIndex((cell) => ID_COLUMN.test(cell));
    const chars = cells.map((cell, position) => CHAR_COLUMN.test(cell) ? position : -1).filter((position) => position >= 0);
    if (id < 0 || !chars.length) continue;
    header = index;
    idIndex = id;
    // 「ローカライズ時最大文字数」优先于原始「最大文字数」。
    charIndexes = [chars.find((position) => LOCALIZED_HINT.test(cells[position])), chars.find((position) => !LOCALIZED_HINT.test(cells[position]))].filter((position) => position !== undefined);
    rowIndex = cells.findIndex((cell) => ROW_COLUMN.test(cell));
    placeIndex = cells.findIndex((cell) => PLACE_COLUMN.test(cell));
    break;
  }
  if (header < 0) {
    cache.set(key, []);
    return [];
  }
  const specs = [];
  const width = lines[header].split(SEPARATOR).length;
  for (let index = header + 1; index < lines.length; index += 1) {
    const cells = lines[index].split(SEPARATOR);
    // 空行、跨表标题行、列数明显不足的行跳过；不因一张表结束就放弃后面的表。
    if (cells.length < 3 || cells.length < width - 1) continue;
    const textId = String(cells[idIndex] || "").trim();
    const pattern = identifierPattern(textId);
    if (!pattern) continue;
    let limit = null;
    for (const position of charIndexes) {
      limit = parseLimitCell(cells[position]);
      if (limit) break;
    }
    if (!limit && rowIndex >= 0) limit = parseLimitCell(cells[rowIndex]);
    if (!limit || (!limit.maxChars && !limit.maxLines)) continue;
    specs.push({
      gop: String(cells[gopIndex] || "").trim(),
      textId,
      pattern,
      place: placeIndex >= 0 ? String(cells[placeIndex] || "").trim() : "",
      note: cells.at(-1) || "",
      quote: lines[index].trim(),
      source,
      ...limit
    });
  }
  if (cache.size > 60) cache.clear();
  cache.set(key, specs);
  return specs;
}

/**
 * 按条目 ID 与文本类型匹配规格；匹配不到返回 null（不设上限）。
 * 同 ID 多行时优先「表示場所」与当前类型一致的那行。
 */
export function matchLayoutSpec(specs, { textId = "", type = "" } = {}) {
  if (!Array.isArray(specs) || !specs.length) return null;
  const id = String(textId || "").trim();
  if (!id) return null;
  const hits = specs.filter((spec) => spec.pattern.test(id));
  if (!hits.length) return null;
  const place = String(type || "").toLowerCase();
  const preferred = place ? hits.filter((spec) => spec.place && spec.place.toLowerCase().includes(place)) : [];
  const pool = preferred.length ? preferred : hits;
  // 同一条目在表里给出不同上限时不能静默取第一个，交给人工核对。
  const signature = (spec) => `${spec.maxChars || 0}x${spec.maxLines || 0}`;
  if (new Set(pool.map(signature)).size > 1) return null;
  const chosen = pool[0];
  return {
    source: chosen.source,
    quote: chosen.quote,
    ...(chosen.maxChars ? { maxChars: chosen.maxChars, counting: "characters" } : {}),
    ...(chosen.maxLines ? { maxLines: chosen.maxLines } : {}),
    textId: chosen.textId,
    place: chosen.place
  };
}

/** 是否含规格表表头（用于区分「不是规格表」与「规格表里没有这一条」）。 */
export function hasLayoutSpecHeader(text) {
  const lines = String(text || "").split(String.fromCharCode(10));
  for (const raw of lines) {
    const line = raw.endsWith(String.fromCharCode(13)) ? raw.slice(0, -1) : raw;
    const cells = line.split(SEPARATOR);
    if (cells.length < 3) continue;
    if (cells.some((cell) => ID_COLUMN.test(cell)) && cells.some((cell) => CHAR_COLUMN.test(cell))) return true;
  }
  return false;
}

export function layoutSpecDecision(text, source, textId, type = "") {
  if (!hasLayoutSpecHeader(text)) return null;
  const rule = matchLayoutSpec(parseLayoutSpec(text, source), { textId, type });
  return rule ? { rule } : { table: true };
}

/** 供 flatRules 使用：从一份资料正文里直接得出当前条目的规格。 */
export function layoutSpecRule(text, source, textId, type = "") {
  return matchLayoutSpec(parseLayoutSpec(text, source), { textId, type });
}
