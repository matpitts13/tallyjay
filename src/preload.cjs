// The bridge between the window and the main process: named calls, nothing
// else. (CommonJS, because sandboxed preloads can't be ES modules.)
const { contextBridge, ipcRenderer } = require("electron");

async function call(channel, payload) {
  const r = await ipcRenderer.invoke(channel, payload);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

contextBridge.exposeInMainWorld("api", {
  load: () => call("tallyjay:load"),
  save: (data) => call("tallyjay:save", data),
  addReceipt: (bytes) => call("tallyjay:add-receipt", { bytes }),
  openReceipt: (name) => call("tallyjay:open-receipt", { name }),
  deleteReceipt: (name) => call("tallyjay:delete-receipt", { name }),
  exportYear: (year, files, receipts) => call("tallyjay:export-year", { year, files, receipts }),
  openDataFolder: () => call("tallyjay:open-data-folder"),
  savePdf: (paper, name) => call("tallyjay:save-pdf", { paper, name }),
  print: (paper) => call("tallyjay:print", { paper }),
  feedback: (kind) => call("tallyjay:feedback", { kind }),
});
