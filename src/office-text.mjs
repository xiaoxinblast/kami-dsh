import JSZip from "jszip";

/**
 * 从 Office 原件中抽取可读正文，用于核对换行/字数规格。
 * 只读、只抽取文本；解析失败或不支持的格式返回 null，由调用方回退到人工查证。
 * 结果按路径与大小缓存，避免同一批次每个句段重复解析同一份参考资料。
 */
const cache = new Map();
const MAX_TEXT = 400_000;
const MAX_ROWS = 20_000;

const decodeXml = (value) => String(value || "")
  .replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, "\"").replace(/&apos;/gu, "'")
  .replace(/&#x([\da-fA-F]+);/gu, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
  .replace(/&#(\d+);/gu, (_, dec) => String.fromCodePoint(Number(dec)))
  .replace(/&amp;/gu, "&");

const clean = (value) => decodeXml(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, "").replace(/\s+/gu, " ").trim();

function paragraphText(xml) {
  const lines = [];
  for (const paragraph of String(xml || "").matchAll(/<(?:\w+:)?p(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?p>/gu)) {
    let line = "";
    for (const run of paragraph[1].matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/gu)) line += decodeXml(run[1]);
    line = clean(line);
    if (line) lines.push(line);
  }
  return lines.join("\n");
}

async function docxText(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const entry = zip.file("word/document.xml");
  if (!entry) return null;
  return paragraphText(await entry.async("string"));
}

async function pptxText(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
    .sort((left, right) => Number(left.match(/\d+/u)[0]) - Number(right.match(/\d+/u)[0]));
  const lines = [];
  for (const name of names) {
    const xml = await zip.file(name).async("string");
    let line = "";
    for (const match of xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/gu)) line += decodeXml(match[1]);
    line = clean(line);
    if (line) lines.push(line);
  }
  return lines.join("\n");
}

async function xlsxText(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const shared = [];
  const sharedEntry = zip.file("xl/sharedStrings.xml");
  if (sharedEntry) {
    const xml = await sharedEntry.async("string");
    for (const item of xml.matchAll(/<(?:\w+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?si>/gu)) {
      let value = "";
      for (const part of item[1].matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/gu)) value += decodeXml(part[1]);
      shared.push(clean(value));
    }
  }
  const sheets = Object.keys(zip.files).filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/u.test(name))
    .sort((left, right) => Number(left.match(/\d+/u)[0]) - Number(right.match(/\d+/u)[0]));
  const lines = [];
  let rows = 0;
  for (const [index, name] of sheets.entries()) {
    const xml = await zip.file(name).async("string");
    lines.push(`【工作表${index + 1}】`);
    for (const row of xml.matchAll(/<(?:\w+:)?row(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?row>/gu)) {
      if (rows++ > MAX_ROWS) { lines.push("（已达到行数上限，后续行未读取）"); break; }
      const cells = [];
      for (const cell of row[1].matchAll(/<(?:\w+:)?c(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?c>/gu)) {
        const attrs = cell[0].slice(0, cell[0].indexOf(">"));
        const type = (attrs.match(/\bt\s*=\s*"([^"]*)"/u) || [])[1] || "";
        let value = "";
        if (type === "s") {
          const pos = Number((cell[1].match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/u) || [])[1]);
          value = Number.isInteger(pos) ? shared[pos] || "" : "";
        } else if (type === "inlineStr") {
          for (const part of cell[1].matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/gu)) value += decodeXml(part[1]);
          value = clean(value);
        } else {
          value = clean((cell[1].match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/u) || [])[1]);
        }
        if (value) cells.push(value);
      }
      if (cells.length) lines.push(cells.join(" | "));
      if (rows > MAX_ROWS) break;
    }
    if (rows > MAX_ROWS) break;
  }
  return lines.join("\n");
}

export async function extractOfficeText(path, bytes, size = bytes?.length || 0) {
  const key = `${path}\u0000${size}\u0000${bytes?.length || 0}`;
  if (cache.has(key)) return cache.get(key);
  let text = null;
  try {
    if (/\.docx$/iu.test(path)) text = await docxText(bytes);
    else if (/\.xlsx$/iu.test(path)) text = await xlsxText(bytes);
    else if (/\.pptx$/iu.test(path)) text = await pptxText(bytes);
  } catch {
    text = null;
  }
  text = text && text.trim() ? text.slice(0, MAX_TEXT) : null;
  if (cache.size > 120) cache.clear();
  cache.set(key, text);
  return text;
}
