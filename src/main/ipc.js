// The only things the window can ask the main process to do: load and save
// the expense records, store and open receipts, export a tax-time folder,
// print or save the report as a PDF, and open a feedback email. Every payload
// is checked here before use; the window never touches the disk itself.
import { BrowserWindow, app, dialog, ipcMain, shell } from "electron";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { checkFeedbackPayload, feedbackMailto } from "./feedback.js";
import { MAX_RECEIPT_BYTES, addReceipt, deleteReceipt, exportYear, loadData, receiptPath, saveData, storePaths } from "./store.js";
import { PAGE_SIZES, checkPrintPayload, checkSavePayload } from "./validate.js";

export const CHANNELS = {
  load: "tallyjay:load",
  save: "tallyjay:save",
  addReceipt: "tallyjay:add-receipt",
  openReceipt: "tallyjay:open-receipt",
  deleteReceipt: "tallyjay:delete-receipt",
  exportYear: "tallyjay:export-year",
  openDataFolder: "tallyjay:open-data-folder",
  savePdf: "tallyjay:save-pdf",
  print: "tallyjay:print",
  feedback: "tallyjay:feedback",
};

/**
 * Wraps a handler so the window always gets { ok, value } or { ok:false, error }.
 * @param {string} channel
 * @param {(e: Electron.IpcMainInvokeEvent, p: unknown) => Promise<unknown>} fn
 */
function handle(channel, fn) {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (e, p) => {
    try {
      // Only Tallyjay's own page may ask.
      if (!e.senderFrame?.url.startsWith("app://tallyjay/")) throw new Error("Not allowed.");
      return { ok: true, value: await fn(e, p) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}

const dataDir = () => app.getPath("userData");

// Saves run one after another, so an older save can never land after a newer one.
let saving = Promise.resolve();

export function registerIpc() {
  handle(CHANNELS.load, async () => {
    const r = await loadData(dataDir());
    return { ...r, folder: dataDir() };
  });

  handle(CHANNELS.save, async (_e, p) => {
    const run = saving.then(() => saveData(dataDir(), p));
    saving = run.catch(() => {});
    return run;
  });

  handle(CHANNELS.addReceipt, async (_e, p) => {
    const bytes = /** @type {any} */ (p)?.bytes;
    if (!(bytes instanceof Uint8Array)) throw new Error("No file.");
    if (bytes.length > MAX_RECEIPT_BYTES) throw new Error("Receipts can be up to 25 MB.");
    return addReceipt(dataDir(), bytes);
  });

  handle(CHANNELS.openReceipt, async (_e, p) => {
    const file = receiptPath(dataDir(), /** @type {any} */ (p)?.name);
    const problem = await shell.openPath(file);
    if (problem) throw new Error(problem);
    return { opened: true };
  });

  handle(CHANNELS.deleteReceipt, async (_e, p) => {
    await deleteReceipt(dataDir(), /** @type {any} */ (p)?.name);
    return { deleted: true };
  });

  handle(CHANNELS.exportYear, async (e, p) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts = {
      title: "Choose where to put the expense folder",
      defaultPath: app.getPath("documents"),
      properties: /** @type {const} */ (["openDirectory", "createDirectory"]),
    };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths[0]) return { exported: false };
    const out = await exportYear(dataDir(), r.filePaths[0], p);
    shell.openPath(out.folder).catch(() => {});
    return { exported: true, ...out };
  });

  handle(CHANNELS.openDataFolder, async () => {
    await fs.mkdir(storePaths(dataDir()).backups, { recursive: true });
    const problem = await shell.openPath(dataDir());
    if (problem) throw new Error(problem);
    return { opened: true };
  });

  handle(CHANNELS.savePdf, async (e, p) => {
    const { paper, name } = checkSavePayload(p);
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts = {
      title: "Save the report as PDF",
      defaultPath: path.join(app.getPath("documents"), name),
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    };
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return { saved: false };
    const pdf = await e.sender.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      pageSize: { width: PAGE_SIZES[paper].width / 25400, height: PAGE_SIZES[paper].height / 25400 },
    });
    await fs.writeFile(r.filePath, pdf);
    return { saved: true, path: r.filePath };
  });

  handle(CHANNELS.print, async (e, p) => {
    const { paper } = checkPrintPayload(p);
    return new Promise((resolve) => {
      e.sender.print({ silent: false, printBackground: true, pageSize: PAGE_SIZES[paper] }, (success, reason) => resolve({ printed: success, reason: success ? "" : reason }));
    });
  });

  handle(CHANNELS.feedback, async (_e, p) => {
    const { kind } = checkFeedbackPayload(p);
    const info = { appName: "Tallyjay", version: app.getVersion(), os: `Windows ${os.release()} (${process.arch}), Electron ${process.versions.electron}` };
    await shell.openExternal(feedbackMailto(kind, info));
    return { opened: true };
  });
}
