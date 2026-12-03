// Reads any CSV or tab-separated export the way a spreadsheet does: the first
// row is the headings, every other row is data. Nothing here knows about any
// marketplace. No DOM or Electron, so the tests load it directly.

/**
 * Turns file bytes into text. Exports are usually UTF-8; older Windows tools
 * write Windows-1252, which shows up as replacement characters in UTF-8.
 * @param {Uint8Array} bytes
 */
export function decodeBytes(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Not valid UTF-8 anywhere in the file: an older Windows export.
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * The separator: whichever of comma, semicolon or tab appears most in the
 * heading row (outside quotes).
 * @param {string} text
 */
export function sniffDelimiter(text) {
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) break;
    else if (!quoted && c in counts) counts[c]++;
  }
  const [best, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return n > 0 ? best : ",";
}

/**
 * RFC 4180 parsing: quoted fields may hold separators, quotes ("") and line breaks.
 * @param {string} text
 * @param {string} [delimiter]
 * @returns {string[][]} rows of raw values (blank rows dropped)
 */
export function parseCsv(text, delimiter = sniffDelimiter(text)) {
  const src = text.replace(/^﻿/, "");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let fieldStart = true;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && fieldStart) {
      quoted = true;
      fieldStart = false;
    } else if (c === delimiter) {
      row.push(field);
      field = "";
      fieldStart = true;
    } else if (c === "\n" || c === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      fieldStart = true;
      if (c === "\r" && src[i + 1] === "\n") i++;
    } else {
      field += c;
      fieldStart = false;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

/**
 * Tidies one value: trims it and undoes tricks exports use to stop
 * spreadsheets mangling long numbers (="123456789", a leading tab or apostrophe).
 * @param {string} v
 */
export function cleanValue(v) {
  let s = v.replace(/^[\t ]+|[\t ]+$/g, "");
  const m = /^="(.*)"$/s.exec(s);
  if (m) s = m[1];
  if (/^'\d/.test(s)) s = s.slice(1);
  return s.trim();
}

/**
 * @typedef {object} Table
 * @property {string[]} headers unique, never empty
 * @property {string[][]} rows each exactly headers.length long
 */

/**
 * The whole file as headings plus rows.
 * @param {string} text
 * @returns {Table}
 */
export function readTable(text) {
  const raw = parseCsv(text);
  if (!raw.length) return { headers: [], rows: [] };
  const seen = new Map();
  const headers = raw[0].map((h, i) => {
    let name = cleanValue(h) || `Column ${i + 1}`;
    const n = (seen.get(name.toLowerCase()) ?? 0) + 1;
    seen.set(name.toLowerCase(), n);
    if (n > 1) name = `${name} (${n})`;
    return name;
  });
  const rows = raw.slice(1).map((r) => headers.map((_, i) => cleanValue(r[i] ?? "")));
  return { headers, rows };
}
