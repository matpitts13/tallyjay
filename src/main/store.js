// Where Tallyjay keeps its records: one JSON file plus a receipts folder, in
// the app's data folder (%APPDATA%\Tallyjay). Writes go to a temporary file
// first and are then renamed, so a crash never leaves a half-written file,
// and a dated copy is kept each day (the last 30). No Electron imports here,
// so the tests can use a temporary folder.
import fs from "node:fs/promises";
import path from "node:path";
import { RECEIPT_NAME, cleanData, newId } from "../shared/expenses.js";

export const MAX_RECEIPT_BYTES = 25 * 1024 * 1024;
export const MAX_DATA_BYTES = 60 * 1024 * 1024;
const KEEP_BACKUPS = 30;

/** @param {string} dir the app's data folder */
export function storePaths(dir) {
  return {
    dir,
    data: path.join(dir, "tallyjay-data.json"),
    receipts: path.join(dir, "receipts"),
    backups: path.join(dir, "backups"),
  };
}

/**
 * Reads the records. A missing file is an empty list; an unreadable one is
 * moved aside (never overwritten) and reported.
 * @param {string} dir
 */
export async function loadData(dir) {
  const p = storePaths(dir);
  let text;
  try {
    text = await fs.readFile(p.data, "utf8");
  } catch (err) {
    if (/** @type {any} */ (err).code === "ENOENT") return { data: cleanData({}), problem: "" };
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  // Anything but an object with an expense list is treated as unreadable and kept aside.
  if (parsed && typeof parsed === "object" && Array.isArray(parsed.expenses)) {
    const data = cleanData(parsed);
    // Rows that were damaged (say, by hand-editing the file) are left out; the file keeps them until the next save.
    const problem = data.dropped ? `${data.dropped} saved ${data.dropped === 1 ? "expense was" : "expenses were"} damaged and left out. Daily copies are in the backups folder.` : "";
    return { data, problem };
  }
  {
    const aside = `${p.data}.unreadable-${Date.now()}`;
    await fs.rename(p.data, aside);
    return { data: cleanData({}), problem: `Your saved expenses couldn't be read, so Tallyjay started a new list. The old file was kept as ${path.basename(aside)}; daily copies are in the backups folder.` };
  }
}

/**
 * Saves the records safely (temporary file, then rename) and keeps a daily copy.
 * @param {string} dir
 * @param {unknown} data checked again here: the window is never trusted
 */
export async function saveData(dir, data) {
  const p = storePaths(dir);
  const clean = cleanData(data);
  const text = JSON.stringify({ version: 1, expenses: clean.expenses, rules: clean.rules });
  if (text.length > MAX_DATA_BYTES) throw new Error("The expense list is too large to save.");
  await fs.mkdir(p.dir, { recursive: true });
  let backupProblem = "";
  try {
    await dailyBackup(p);
  } catch (err) {
    // A backup problem never stops the save itself.
    backupProblem = err instanceof Error ? err.message : String(err);
  }
  const tmp = `${p.data}.tmp-${process.pid}`;
  try {
    await fs.writeFile(tmp, text, "utf8");
    // Windows can briefly lock a file (antivirus, indexing): try the rename a few times.
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmp, p.data);
        break;
      } catch (err) {
        if (attempt >= 4 || !["EPERM", "EACCES", "EBUSY"].includes(/** @type {any} */ (err).code)) throw err;
        await new Promise((r) => setTimeout(r, 100 * (attempt + 1)));
      }
    }
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return { saved: clean.expenses.length, backupProblem };
}

/** @param {ReturnType<typeof storePaths>} p */
async function dailyBackup(p) {
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const target = path.join(p.backups, `tallyjay-data-${stamp}.json`);
  try {
    await fs.access(target);
    return; // already have today's copy
  } catch {
    // none yet today
  }
  try {
    await fs.mkdir(p.backups, { recursive: true });
    await fs.copyFile(p.data, target);
  } catch (err) {
    if (/** @type {any} */ (err).code === "ENOENT") return; // nothing saved yet
    throw err;
  }
  const old = (await fs.readdir(p.backups)).filter((f) => /^tallyjay-data-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  for (const f of old.slice(0, Math.max(0, old.length - KEEP_BACKUPS))) await fs.rm(path.join(p.backups, f), { force: true });
}

/**
 * What kind of file a receipt is, from its first bytes (not its name).
 * @param {Uint8Array} b
 * @returns {string|null} extension
 */
export function receiptType(b) {
  const at = (i, ...xs) => xs.every((x, k) => b[i + k] === x);
  if (at(0, 0x25, 0x50, 0x44, 0x46)) return "pdf";
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "png";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  if (at(4, 0x66, 0x74, 0x79, 0x70) && /^(heic|heix|mif1|msf1|hevc)$/.test(String.fromCharCode(...b.slice(8, 12)))) return "heic";
  return null;
}

/**
 * Copies a receipt into the receipts folder under a new random name.
 * @param {string} dir
 * @param {Uint8Array} bytes
 * @returns {Promise<string>} the new file name
 */
export async function addReceipt(dir, bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error("That file is empty.");
  if (bytes.length > MAX_RECEIPT_BYTES) throw new Error("Receipts can be up to 25 MB.");
  const ext = receiptType(bytes);
  if (!ext) throw new Error("Receipts can be a PDF or a photo (JPG, PNG, WebP, GIF or HEIC).");
  const p = storePaths(dir);
  await fs.mkdir(p.receipts, { recursive: true });
  const name = `${newId()}.${ext}`;
  await fs.writeFile(path.join(p.receipts, name), bytes, { flag: "wx" });
  return name;
}

/**
 * Full path of a stored receipt, or an error for any name the app didn't make.
 * @param {string} dir
 * @param {unknown} name
 */
export function receiptPath(dir, name) {
  if (typeof name !== "string" || !RECEIPT_NAME.test(name)) throw new Error("Unknown receipt.");
  return path.join(storePaths(dir).receipts, name);
}

/** @param {string} dir @param {unknown} name */
export async function deleteReceipt(dir, name) {
  await fs.rm(receiptPath(dir, name), { force: true });
}

/**
 * Writes a tax-time folder: the spreadsheets plus copies of the year's receipts.
 * @param {string} dir the app's data folder
 * @param {string} parent the folder the user picked
 * @param {unknown} payload {year, files: {name: text}, receipts: string[]}
 */
export async function exportYear(dir, parent, payload) {
  const o = /** @type {any} */ (payload) ?? {};
  const year = Number(o.year);
  if (!Number.isInteger(year) || year < 1990 || year > 2100) throw new Error("Unknown year.");
  const files = o.files && typeof o.files === "object" ? Object.entries(o.files) : [];
  for (const [name, text] of files) {
    if (!/^[a-z]+-\d{4}\.csv$/.test(name) || typeof text !== "string" || text.length > 50 * 1024 * 1024) throw new Error("Bad export file.");
  }
  const receipts = Array.isArray(o.receipts) ? o.receipts : [];
  let target = path.join(parent, `Tallyjay ${year} expenses`);
  for (let n = 2; ; n++) {
    try {
      await fs.mkdir(target);
      break;
    } catch (err) {
      if (/** @type {any} */ (err).code !== "EEXIST" || n > 99) throw err;
      target = path.join(parent, `Tallyjay ${year} expenses (${n})`);
    }
  }
  for (const [name, text] of files) await fs.writeFile(path.join(target, name), text, "utf8");
  let copied = 0;
  let missing = 0;
  if (receipts.length) await fs.mkdir(path.join(target, "receipts"));
  for (const name of receipts) {
    try {
      await fs.copyFile(receiptPath(dir, name), path.join(target, "receipts", name));
      copied++;
    } catch (err) {
      // A receipt file that's gone is reported; anything else (disk full, no permission) stops the export.
      if (/** @type {any} */ (err).code !== "ENOENT") throw err;
      missing++;
    }
  }
  return { folder: target, copied, missing };
}
