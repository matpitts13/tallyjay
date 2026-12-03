// Tallyjay: main process. Serves the window's files from app://tallyjay/ (ES
// modules under a strict Content Security Policy) and registers the IPC calls
// in ipc.js. Nothing in the window touches the disk directly.
import { app, BrowserWindow, net, protocol } from "electron";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerIpc } from "./ipc.js";
import { resolveAppUrl, servedFolders } from "./serve.js";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.join(SRC, "..");
const SERVED = servedFolders(SRC, ROOT);

if (process.env.TALLYJAY_USER_DATA) app.setPath("userData", process.env.TALLYJAY_USER_DATA);

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

function serveApp() {
  protocol.handle("app", (request) => {
    const file = resolveAppUrl(request.url, SERVED);
    if (!file) return new Response("Not found", { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    title: "Tallyjay",
    icon: path.join(ROOT, "build", "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(SRC, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  // The window never opens popups or navigates away (a stray drop would otherwise open the file).
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  // Unsaved changes are written before the window closes (up to 3 seconds).
  let closing = false;
  win.on("close", (e) => {
    if (closing) return;
    e.preventDefault();
    closing = true;
    const done = () => !win.isDestroyed() && win.close();
    const timer = setTimeout(done, 3000);
    win.webContents
      .executeJavaScript("window.__flushSave ? window.__flushSave() : null")
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        done();
      });
  });
  win.loadURL("app://tallyjay/renderer/index.html");
  if (process.env.TALLYJAY_SMOKE) smokeTest(win, process.env.TALLYJAY_SMOKE, process.env.TALLYJAY_SMOKE_FILES);
}

/**
 * `npm run smoke`: adds expenses by hand (one with a receipt), imports the
 * sample bank and card statements, sorts a vendor, checks the totals, saves
 * the report as a PDF, then reloads the window to prove everything was saved.
 * @param {BrowserWindow} win
 * @param {string} outFile screenshot path (smoke.png)
 * @param {string|undefined} files statement CSVs separated by "|"
 */
function smokeTest(win, outFile, files) {
  const problems = [];
  win.webContents.on("console-message", (e) => {
    const level = e.level ?? "info";
    if (level === "error" || level === "warning") problems.push(`${level}: ${e.message}`);
  });
  win.webContents.on("render-process-gone", (_e, d) => problems.push(`renderer gone: ${d.reason}`));
  const expect = (ok, what) => {
    if (!ok) problems.push(what);
  };
  win.webContents.once("did-finish-load", async () => {
    const fs = await import("node:fs");
    const js = (code) => win.webContents.executeJavaScript(code);
    const out = (suffix) => outFile.replace(/\.png$/, suffix);
    const shot = async (suffix) => {
      await new Promise((r) => setTimeout(r, 400)); // capturePage can return the previous frame
      fs.writeFileSync(out(suffix), (await win.webContents.capturePage()).toPNG());
    };
    try {
      await js("window.__smokeReady");
      await shot("-empty.png");
      // A 1×1 PNG stands in for a receipt photo.
      const png = [...Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")];
      for (const f of [
        { date: "2026-03-14", amount: "$184.20", vendor: "Uline", receipt: png },
        { date: "2026-03-20", amount: "12.99", vendor: "Canva" },
        { date: "2026-04-02", amount: "(45.00)", vendor: "Craft Supply Co", category: "materials" },
      ]) {
        const r = await js(`window.__smokeAdd(${JSON.stringify(f)})`);
        expect(!r.error, `add ${f.vendor}: ${r.error}`);
      }
      let s = await js("window.__smokeState()");
      expect(s.count === 3 && s.total === 24219 && s.receipts === 1, `after adding by hand: ${JSON.stringify(s)}`);
      for (const f of (files || "").split("|").filter(Boolean)) {
        const name = path.basename(f);
        const r = await js(`window.__smokeImport(${JSON.stringify(name)}, ${JSON.stringify([...fs.readFileSync(f)])})`);
        console.log(`${name}: ${r.preview}`);
        expect(/Found [1-9]/.test(r.preview), `${name}: nothing found`);
      }
      // Importing the same statement again adds nothing.
      const again = (files || "").split("|")[0];
      const r2 = await js(`window.__smokeImport("again.csv", ${JSON.stringify([...fs.readFileSync(again)])})`);
      expect(/Found 0/.test(r2.preview), `re-import should find nothing new: ${r2.preview}`);
      const cat = await js(`window.__smokeCategorize("joann", "materials")`);
      console.log(`categorize: ${cat.status}`);
      expect(cat.changed, "no uncategorized JOANN expense to sort");
      s = await js("window.__smokeState()");
      console.log(`state: ${JSON.stringify(s)}`);
      expect(s.csv === s.count || s.year !== "2026", `CSV rows ${s.csv} vs expenses ${s.count}`);
      await shot("-list.png");
      await js(`document.querySelector(".preview").scrollTop = 99999`);
      await shot("-list-bottom.png");
      await js("window.__smokeReport()");
      fs.writeFileSync(out("-report.pdf"), await win.webContents.printToPDF({ printBackground: true, pageSize: "Letter" }));
      await js("window.__smokeEndReport()");
      await js("window.__smokeFlush()");
      // Reload: everything must come back from the saved file.
      const before = s;
      await new Promise((res) => {
        win.webContents.once("did-finish-load", res);
        win.webContents.reload();
      });
      await js("window.__smokeReady");
      const after = await js("window.__smokeState()");
      expect(after.count === before.count && after.total === before.total && after.receipts === before.receipts, `after reload: ${JSON.stringify(after)} vs ${JSON.stringify(before)}`);
      console.log(`reloaded: ${after.count} expenses, total ${after.total} cents, ${after.receipts} receipts`);
      await shot("-reloaded.png");
      await js(`document.getElementById("feedback-menu").showPopover()`);
      await shot("-feedback.png");
      await js(`document.getElementById("feedback-menu").hidePopover()`);
    } catch (err) {
      problems.push(`smoke crashed: ${err instanceof Error ? err.message : err}`);
    }
    console.log(problems.length ? `SMOKE problems:\n${problems.join("\n")}` : "SMOKE ok: no console errors");
    app.exit(problems.length ? 1 : 0);
  });
}

app.setAppUserModelId("app.flockton.tallyjay");

if (!process.env.TALLYJAY_SMOKE && !app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});
// The app never asks for camera, microphone, location or notifications.
app.on("web-contents-created", (_e, contents) => {
  contents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
});

app.whenReady().then(() => {
  serveApp();
  registerIpc();
  createWindow();
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());
