import JSZip from "jszip";

/**
 * 从 Office 原件中抽取可读正文，用于核对换行/字数规格与生成资料用途。
 * 只读、只抽取文本；解析失败或不支持的格式返回 null，由调用方回退到人工查证。
 * 结果按路径与大小缓存，避免同一批次每个句段重复解析同一份参考资料。
 *
 * 注意：这里的正则刻意不使用反斜杠转义（用 [^] 表示任意字符、[A-Za-z0-9_] 代替 \w、
 * 用前瞻 (?=[ >/]) 代替 \b），避免代码被外部工具改写时把 \b 变成退格字符导致永不匹配。
 */
const cache = new Map();
const MAX_TEXT = 400_000;
const MAX_ROWS = 20_000;

const prefix = "(?:[A-Za-z0-9_]+:)?";
const boundary = "(?=[ >/])";
const anyChar = "[^]*?";

const tagRe = (name) => new RegExp("<" + prefix + name + boundary + "[^>]*>(" + anyChar + ")<\\/" + prefix + name + ">", "gu");
const tagReSingle = (name) => new RegExp("<" + prefix + name + boundary + "[^>]*>(" + anyChar + ")<\\/" + prefix + name + ">", "u");

const DOCX_PARAGRAPH = tagRe("p");
const TEXT_NODE = tagRe("t");
const XLSX_SHARED = tagRe("si");
const XLSX_ROW = tagRe("row");
const XLSX_CELL = new RegExp("<" + prefix + "c" + boundary + "([^>]*)>(" + anyChar + ")<\\/" + prefix + "c>", "gu");
const XLSX_VALUE = tagReSingle("v");

const decodeXml = (value) => String(value || "")
  .replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, "\"").replace(/&apos;/gu, "'")
  .replace(/&#x([0-9a-fA-F]+);/gu, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
  .replace(/&#([0-9]+);/gu, (_, dec) => String.fromCodePoint(Number(dec)))
  .replace(/&amp;/gu, "&");

/** 去控制字符并把连续空白压成一个空格；用码点过滤，避免依赖正则转义。 */
const clean = (value) => {
  const decoded = decodeXml(value);
  let out = "";
  for (const ch of decoded) {
    const code = ch.codePointAt(0);
    if (code === 9 || code === 10 || code === 13 || code >= 32) out += ch;
  }
  return out.replace(/ {2,}/gu, " ").trim();
};

const NEWLINE = String.fromCharCode(10);

function paragraphText(xml) {
  const lines = [];
  for (const paragraph of String(xml || "").matchAll(DOCX_PARAGRAPH)) {
    let line = "";
    for (const run of paragraph[1].matchAll(TEXT_NODE)) line += decodeXml(run[1]);
    line = clean(line);
    if (line) lines.push(line);
  }
  return lines.join(NEWLINE);
}

async function docxText(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const entry = zip.file("word/document.xml");
  if (!entry) return null;
  return paragraphText(await entry.async("string"));
}

function slideNumber(name) {
  const found = name.match(/[0-9]+/u);
  return found ? Number(found[0]) : 0;
}

async function pptxText(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files)
    .filter((name) => name.startsWith("ppt/slides/slide") && name.endsWith(".xml"))
    .sort((left, right) => slideNumber(left) - slideNumber(right));
  const lines = [];
  for (const name of names) {
    const xml = await zip.file(name).async("string");
    let line = "";
    for (const match of xml.matchAll(TEXT_NODE)) line += decodeXml(match[1]);
    line = clean(line);
    if (line) lines.push(line);
  }
  return lines.join(NEWLINE);
}

async function xlsxText(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const shared = [];
  const sharedFile = zip.file("xl/sharedStrings.xml");
  if (sharedFile) {
    const xml = await sharedFile.async("string");
    for (const item of xml.matchAll(XLSX_SHARED)) {
      const parts = [...item[1].matchAll(TEXT_NODE)].map((part) => decodeXml(part[1]));
      shared.push(clean(parts.join("")));
    }
  }
  const names = Object.keys(zip.files)
    .filter((name) => name.startsWith("xl/worksheets/sheet") && name.endsWith(".xml"))
    .sort((left, right) => slideNumber(left) - slideNumber(right));
  const lines = [];
  let rows = 0;
  for (const [index, name] of names.entries()) {
    const xml = await zip.file(name).async("string");
    lines.push("【工作表" + (index + 1) + "】");
    for (const row of xml.matchAll(XLSX_ROW)) {
      if (rows++ > MAX_ROWS) { lines.push("（已达到行数上限，后续行未读取）"); break; }
      const cells = [];
      for (const cell of row[1].matchAll(XLSX_CELL)) {
        const attrs = cell[1];
        const inner = cell[2];
        const type = (attrs.match(/(?:^|[ ])t[ ]*=[ ]*"([^"]*)"/u) || [])[1] || "";
        const value = inner.match(XLSX_VALUE);
        let text = "";
        if (type === "s" && value) text = shared[Number(value[1])] || "";
        else if (type === "inlineStr") text = clean([...inner.matchAll(TEXT_NODE)].map((part) => decodeXml(part[1])).join(""));
        else if (value) text = clean(value[1]);
        if (text) cells.push(text);
      }
      if (cells.length) lines.push(cells.join(" | "));
      if (rows > MAX_ROWS) break;
    }
    if (rows > MAX_ROWS) break;
  }
  return lines.join(NEWLINE);
}

export async function extractOfficeText(path, bytes, size = bytes?.length || 0) {
  const key = path + String.fromCharCode(0) + size + String.fromCharCode(0) + (bytes?.length || 0);
  if (cache.has(key)) return cache.get(key);
  const lower = String(path || "").toLowerCase();
  let text = null;
  try {
    if (lower.endsWith(".docx")) text = await docxText(bytes);
    else if (lower.endsWith(".xlsx")) text = await xlsxText(bytes);
    else if (lower.endsWith(".pptx")) text = await pptxText(bytes);
  } catch (error) {
    console.error("[Kami] Office 抽取失败", path, String(error.message || error));
    text = null;
  }
  text = text && text.trim() ? text.slice(0, MAX_TEXT) : null;
  if (cache.size > 120) cache.clear();
  cache.set(key, text);
  return text;
}
