// Tallyjay window: add expenses (with receipts), import bank or card
// statements, sort everything into Schedule C categories, and export a
// tax-time folder or a PDF report. The records live in a file the main
// process keeps; this window only asks it to load and save.
import { decodeBytes, readTable } from "../shared/csv.js";
import {
  CATEGORIES,
  expensesCsv,
  expensesFromStatement,
  formatMoney,
  guessBankMapping,
  newId,
  parseMoney,
  suggestCategory,
  summarize,
  summaryCsv,
  vendorKey,
} from "../shared/expenses.js";

const MAX_FILE_BYTES = 30 * 1024 * 1024;
const LIST_PAGE = 300;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const $ = (id) => /** @type {any} */ (document.getElementById(id));
const el = {
  form: $("form"),
  formTitle: $("form-title"),
  date: $("f-date"),
  amount: $("f-amount"),
  vendor: $("f-vendor"),
  category: $("f-category"),
  catHint: $("f-cat-hint"),
  paid: $("f-paid"),
  attach: $("f-attach"),
  receiptOpen: $("f-receipt-open"),
  receiptRemove: $("f-receipt-remove"),
  receiptFile: $("receipt-file"),
  note: $("f-note"),
  error: $("f-error"),
  submit: $("f-submit"),
  cancel: $("f-cancel"),
  del: $("f-delete"),
  status: $("status"),
  importBox: $("import-box"),
  importPick: $("import-pick"),
  importFile: $("import-file"),
  importSetup: $("import-setup"),
  importName: $("import-name"),
  importFields: $("import-fields"),
  importSign: $("import-sign"),
  importOrder: $("import-order"),
  importPaid: $("import-paid"),
  importPreview: $("import-preview"),
  importAdd: $("import-add"),
  importCancel: $("import-cancel"),
  openData: $("open-data"),
  year: $("year"),
  yearNote: $("year-note"),
  cards: $("cards"),
  totals: $("totals"),
  search: $("search"),
  filterCat: $("filter-cat"),
  filterMonth: $("filter-month"),
  list: $("list"),
  listMore: $("list-more"),
  savePdf: $("save-pdf"),
  exportBtn: $("export"),
  vendors: $("vendors"),
  paidList: $("paid-list"),
  printRoot: $("print-root"),
};

/** @typedef {import("../shared/expenses.js").Expense} Expense */

// ---------- Records (kept by the main process) ----------

/** @type {{expenses: Expense[], rules: Record<string,string>}} */
let data = { expenses: [], rules: {} };
let loaded = false;

let saveTimer = 0;
/** Something changed that isn't saved yet. */
let dirty = false;
/** The save in progress, if any. @type {Promise<void>|null} */
let inFlight = null;
/** Receipt files to delete once the change that dropped them is saved. @type {string[]} */
let deleteAfterSave = [];

/** Saves shortly after a change (the main process writes them in order). */
function remember() {
  if (!loaded) return;
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => saveNow().catch(() => {}), 250);
}

/** Saves now if anything changed; waits for a save already under way. */
async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (inFlight) await inFlight.catch(() => {});
  if (!loaded || !dirty) return;
  dirty = false;
  const drop = deleteAfterSave;
  deleteAfterSave = [];
  inFlight = (async () => {
    try {
      const r = await window.api.save(data);
      for (const name of drop) window.api.deleteReceipt(name).catch(() => {});
      if (r.backupProblem) setStatus(`Saved, but today's backup copy couldn't be made: ${r.backupProblem}`, true);
    } catch (err) {
      dirty = true; // tried again on the next change or when closing
      deleteAfterSave = [...drop, ...deleteAfterSave];
      setStatus(`Couldn't save: ${err instanceof Error ? err.message : err}. Your changes are still here; Tallyjay tries again on your next change and when you close it.`, true);
      throw err;
    }
  })();
  try {
    await inFlight;
  } finally {
    inFlight = null;
  }
}

/** Deletes a receipt file after the next successful save. @param {string|null} name */
function dropReceiptLater(name) {
  if (name) deleteAfterSave.push(name);
}

// The main process calls this before the window closes: finish any save, and retry once if it failed.
// @ts-ignore
window.__flushSave = async () => {
  for (let attempt = 0; attempt < 2 && (dirty || inFlight); attempt++) {
    try {
      await saveNow();
    } catch {
      // try once more
    }
  }
};

const prefs = loadPrefs();
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem("tallyjay.prefs") ?? "{}") ?? {};
    return { lastPaid: typeof p.lastPaid === "string" ? p.lastPaid.slice(0, 60) : "", order: p.order === "dmy" ? "dmy" : "mdy" };
  } catch {
    return { lastPaid: "", order: "mdy" };
  }
}
function savePrefs() {
  try {
    localStorage.setItem("tallyjay.prefs", JSON.stringify(prefs));
  } catch {
    // only conveniences live here
  }
}

const view = {
  year: String(new Date().getFullYear()),
  search: "",
  category: "",
  month: "",
  shown: LIST_PAGE,
};

// ---------- The form ----------

/** The expense being edited (null = adding a new one). @type {Expense|null} */
let editing = null;
/** Receipt attached in the form but not saved yet. @type {string|null} */
let draftReceipt = null;
/** Receipt the edited expense had before (deleted only once the change is saved). @type {string|null} */
let originalReceipt = null;
/** Did the user pick the category themselves (so typing the vendor doesn't change it)? */
let categoryTouched = false;
/** Counts form resets and edits, so a receipt that finishes copying late can tell the form moved on. */
let formGeneration = 0;

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

for (const [id, c] of Object.entries(CATEGORIES)) el.category.add(new Option(id === "uncategorized" ? "Choose a category…" : c.label, id));

function showCatHint() {
  const c = CATEGORIES[el.category.value];
  el.catHint.textContent = !c || !c.line ? (el.category.value === "personal" ? "Kept in the list but left out of the totals." : "") : `Schedule C line ${c.line}${c.hint ? `. ${c.hint}.` : ""}`;
}

function showReceipt() {
  el.receiptOpen.hidden = el.receiptRemove.hidden = !draftReceipt;
  el.attach.lastChild.textContent = draftReceipt ? "Replace…" : "Attach…";
}

function resetForm(keepDate = true) {
  // A receipt attached to a new expense that was never added is removed.
  if (draftReceipt && draftReceipt !== originalReceipt) window.api.deleteReceipt(draftReceipt).catch(() => {});
  formGeneration++;
  editing = null;
  draftReceipt = null;
  originalReceipt = null;
  categoryTouched = false;
  const date = keepDate && el.date.value ? el.date.value : today();
  el.form.reset();
  el.date.value = date;
  el.paid.value = prefs.lastPaid;
  el.category.value = "uncategorized";
  el.formTitle.textContent = "Add an expense";
  el.submit.textContent = "Add expense";
  el.cancel.hidden = el.del.hidden = true;
  el.error.textContent = "";
  el.form.classList.remove("is-editing");
  showReceipt();
  showCatHint();
  renderList(); // un-highlights the row that was being edited
}

/** @param {Expense} e */
function editExpense(e) {
  if (draftReceipt && draftReceipt !== originalReceipt) window.api.deleteReceipt(draftReceipt).catch(() => {});
  formGeneration++;
  editing = e;
  draftReceipt = originalReceipt = e.receipt;
  categoryTouched = true;
  el.date.value = e.date;
  el.amount.value = formatMoney(e.cents);
  el.vendor.value = e.vendor;
  el.category.value = e.category;
  el.paid.value = e.paidWith;
  el.note.value = e.note;
  el.formTitle.textContent = "Edit expense";
  el.submit.textContent = "Save changes";
  el.cancel.hidden = el.del.hidden = false;
  el.del.textContent = "Delete";
  el.error.textContent = "";
  el.form.classList.add("is-editing");
  showReceipt();
  showCatHint();
  renderList();
  el.amount.focus();
  el.amount.select();
}

el.vendor.addEventListener("input", () => {
  if (categoryTouched) return;
  el.category.value = suggestCategory(el.vendor.value, data.rules);
  showCatHint();
});
el.category.addEventListener("change", () => {
  categoryTouched = true;
  showCatHint();
});

el.form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const cents = parseMoney(el.amount.value);
  const problems = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(el.date.value)) problems.push("Pick the date.");
  if (cents == null || cents === 0) problems.push("Type the amount, like 12.50.");
  if (problems.length) {
    el.error.textContent = problems.join(" ");
    (cents == null || cents === 0 ? el.amount : el.date).focus();
    return;
  }
  const fields = {
    date: el.date.value,
    cents: Math.abs(/** @type {number} */ (cents)),
    vendor: el.vendor.value.trim().slice(0, 120),
    category: el.category.value,
    note: el.note.value.trim().slice(0, 500),
    paidWith: el.paid.value.trim().slice(0, 60),
    receipt: draftReceipt,
  };
  learnRule(fields.vendor, fields.category);
  if (editing) {
    if (originalReceipt && originalReceipt !== draftReceipt) dropReceiptLater(originalReceipt);
    Object.assign(editing, fields);
    setStatus("Saved.");
  } else {
    data.expenses.push({ id: newId(), ...fields });
    setStatus(`Added ${formatMoney(fields.cents)}${fields.vendor ? ` to ${fields.vendor}` : ""}.`);
  }
  prefs.lastPaid = fields.paidWith;
  savePrefs();
  view.year = fields.date.slice(0, 4);
  draftReceipt = originalReceipt = null; // now belongs to the saved expense
  remember();
  renderAll();
  resetForm();
  el.amount.focus();
});

el.cancel.addEventListener("click", () => {
  if (editing) draftReceipt = draftReceipt === originalReceipt ? null : draftReceipt;
  resetForm();
});

let deleteArmed = 0;
el.del.addEventListener("click", () => {
  if (!editing) return;
  if (!deleteArmed) {
    el.del.textContent = "Click again to delete";
    deleteArmed = window.setTimeout(() => ((deleteArmed = 0), (el.del.textContent = "Delete")), 4000);
    return;
  }
  clearTimeout(deleteArmed);
  deleteArmed = 0;
  const gone = editing;
  data.expenses = data.expenses.filter((x) => x !== gone);
  if (gone.receipt) dropReceiptLater(gone.receipt);
  if (draftReceipt && draftReceipt !== gone.receipt) window.api.deleteReceipt(draftReceipt).catch(() => {}); // never saved
  draftReceipt = originalReceipt = null;
  setStatus(`Deleted ${formatMoney(gone.cents)}${gone.vendor ? ` to ${gone.vendor}` : ""}.`);
  remember();
  renderAll();
  resetForm();
});

// ---------- Receipts ----------

/** @param {File|undefined} file */
async function attachReceipt(file) {
  if (!file) return;
  if (file.size > 25 * 1024 * 1024) return setStatus(`${file.name} is larger than 25 MB.`, true);
  const forForm = formGeneration;
  try {
    const name = await window.api.addReceipt(new Uint8Array(await file.arrayBuffer()));
    // The form moved on (added, cancelled or another expense opened) while the file was copied.
    if (forForm !== formGeneration) {
      window.api.deleteReceipt(name).catch(() => {});
      return setStatus("The receipt wasn't attached because the form changed. Attach it again.", true);
    }
    if (draftReceipt && draftReceipt !== originalReceipt) window.api.deleteReceipt(draftReceipt).catch(() => {});
    draftReceipt = name;
    showReceipt();
    setStatus(editing ? "Receipt attached. Click Save changes to keep it." : "Receipt attached. It's saved with the expense when you add it.");
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), true);
  }
}
el.attach.addEventListener("click", () => el.receiptFile.click());
el.receiptFile.addEventListener("change", () => {
  const f = el.receiptFile.files?.[0];
  el.receiptFile.value = "";
  attachReceipt(f);
});
el.receiptOpen.addEventListener("click", () => openReceipt(draftReceipt));
el.receiptRemove.addEventListener("click", () => {
  if (draftReceipt && draftReceipt !== originalReceipt) window.api.deleteReceipt(draftReceipt).catch(() => {});
  draftReceipt = null;
  showReceipt();
});
/** @param {string|null} name */
async function openReceipt(name) {
  if (!name) return;
  try {
    await window.api.openReceipt(name);
  } catch (err) {
    setStatus(`Couldn't open the receipt: ${err instanceof Error ? err.message : err}`, true);
  }
}

// A receipt can be dropped on the form; files dropped elsewhere do nothing.
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
el.form.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  el.form.classList.add("is-over");
});
el.form.addEventListener("dragleave", () => el.form.classList.remove("is-over"));
el.form.addEventListener("drop", (e) => {
  e.preventDefault();
  e.stopPropagation();
  el.form.classList.remove("is-over");
  attachReceipt(e.dataTransfer?.files?.[0]);
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

// ---------- Categories learned per vendor ----------

/** Remembers the category chosen for a vendor, for next time. @param {string} vendor @param {string} category */
function learnRule(vendor, category) {
  const key = vendorKey(vendor);
  if (!key || category === "uncategorized") return;
  data.rules[key] = category;
}

/**
 * Changes one expense's category from the list, and also sorts the other
 * uncategorized expenses from the same vendor.
 * @param {Expense} e
 * @param {string} category
 */
function setCategory(e, category) {
  e.category = category;
  // The same expense is open in the form: keep the form in step, or saving it would undo this.
  if (editing === e) {
    el.category.value = category;
    showCatHint();
  }
  learnRule(e.vendor, category);
  const key = vendorKey(e.vendor);
  let others = 0;
  if (key && category !== "uncategorized") {
    for (const x of data.expenses) {
      if (x !== e && x.category === "uncategorized" && vendorKey(x.vendor) === key) {
        x.category = category;
        others++;
        if (editing === x) {
          el.category.value = category;
          showCatHint();
        }
      }
    }
  }
  setStatus(others ? `Also set ${others} other ${e.vendor} ${others === 1 ? "expense" : "expenses"} to ${CATEGORIES[category].label}.` : "");
  remember();
  renderAll();
}

// ---------- Statement import ----------

/** @type {{name: string, table: {headers: string[], rows: string[][]}, map: ReturnType<typeof guessBankMapping>}|null} */
let pending = null;

/** @param {File|undefined} file */
async function openStatement(file) {
  if (!file) return;
  if (file.size > MAX_FILE_BYTES) return setStatus(`${file.name} is larger than 30 MB.`, true);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if ((bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) return setStatus(`${file.name} is an Excel file. Download the statement as CSV instead, or in Excel use File > Save As > CSV.`, true);
  const table = readTable(decodeBytes(bytes));
  if (!table.rows.length) return setStatus(`${file.name} has no rows.`, true);
  pending = { name: file.name, table, map: guessBankMapping(table.headers) };
  el.importName.textContent = file.name;
  el.importSetup.hidden = false;
  el.importOrder.value = prefs.order;
  el.importPaid.value = prefs.lastPaid;
  renderImportFields();
  previewImport();
}

const IMPORT_FIELDS = [
  ["date", "Date"],
  ["vendor", "Description"],
  ["amount", "Amount"],
  ["debit", "Money out (if separate)"],
  ["credit", "Money in (if separate)"],
];

function renderImportFields() {
  if (!pending) return;
  const p = pending;
  el.importFields.replaceChildren(
    ...IMPORT_FIELDS.map(([id, label]) => {
      const row = document.createElement("label");
      row.className = "row";
      const span = document.createElement("span");
      span.className = "row-label";
      span.textContent = label;
      const sel = document.createElement("select");
      sel.add(new Option("(none)", ""));
      for (const h of p.table.headers) sel.add(new Option(h, h));
      sel.value = p.map[id] ?? "";
      sel.addEventListener("change", () => {
        p.map = { ...p.map, [id]: sel.value || null };
        previewImport();
      });
      row.append(span, sel);
      return row;
    }),
  );
}

function importResult() {
  if (!pending) return null;
  return expensesFromStatement(pending.table, pending.map, {
    outIs: el.importSign.value,
    order: el.importOrder.value,
    rules: data.rules,
    existing: data.expenses,
    paidWith: el.importPaid.value,
  });
}

function previewImport() {
  const r = importResult();
  if (!r || !pending) return;
  const m = pending.map;
  if (!m.date || (!m.amount && !m.debit)) {
    el.importPreview.textContent = "Pick the Date column and the Amount (or Money out) column.";
    el.importAdd.disabled = true;
    return;
  }
  const n = r.expenses.length;
  const total = r.expenses.reduce((t, e) => t + e.cents, 0);
  const parts = [`Found ${n} ${n === 1 ? "purchase" : "purchases"} (${formatMoney(total)})`];
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  if (r.skipped.incoming) parts.push(`${plural(r.skipped.incoming, "deposit or payment", "deposits or payments")} left out`);
  if (r.skipped.duplicate) parts.push(`${r.skipped.duplicate} already in your list`);
  if (r.skipped.unreadable) parts.push(`${plural(r.skipped.unreadable, "row", "rows")} without a date or amount`);
  const sorted = r.expenses.filter((e) => e.category !== "uncategorized").length;
  if (n) parts.push(`${sorted} sorted into a category already`);
  el.importPreview.textContent = `${parts.join(" · ")}.${el.importSign.value === "auto" && pending.map.amount ? ` Spending looks ${r.outIs}: if that's wrong, change “Spending shows as”.` : ""}`;
  el.importAdd.disabled = n === 0;
  el.importAdd.textContent = n ? `Add ${n} ${n === 1 ? "expense" : "expenses"}` : "Add expenses";
}

function addImported() {
  const r = importResult();
  if (!r || !pending || !r.expenses.length) return;
  for (const e of r.expenses) data.expenses.push({ ...e, id: newId() });
  prefs.order = el.importOrder.value;
  prefs.lastPaid = el.importPaid.value.trim().slice(0, 60);
  savePrefs();
  const years = [...new Set(r.expenses.map((e) => e.date.slice(0, 4)))].sort();
  view.year = years[years.length - 1];
  view.category = "";
  const need = r.expenses.filter((e) => e.category === "uncategorized").length;
  setStatus(`Added ${r.expenses.length} expenses from ${pending.name}.${need ? ` ${need} need a category: choose one in the list and Tallyjay remembers it for that vendor.` : ""}`);
  if (need) view.category = "uncategorized";
  closeImport();
  remember();
  renderAll();
}

function closeImport() {
  pending = null;
  el.importSetup.hidden = true;
  el.importPreview.textContent = "";
}

el.importPick.addEventListener("click", () => el.importFile.click());
el.importFile.addEventListener("change", () => {
  const f = el.importFile.files?.[0];
  el.importFile.value = "";
  openStatement(f).catch((err) => setStatus(err instanceof Error ? err.message : String(err), true));
});
for (const x of [el.importSign, el.importOrder]) x.addEventListener("change", previewImport);
el.importPaid.addEventListener("input", previewImport);
el.importAdd.addEventListener("click", addImported);
el.importCancel.addEventListener("click", closeImport);

// ---------- Year view ----------

function years() {
  const ys = new Set(data.expenses.map((e) => e.date.slice(0, 4)));
  ys.add(String(new Date().getFullYear()));
  ys.add(view.year);
  return [...ys].sort().reverse();
}

function yearExpenses() {
  return data.expenses.filter((e) => e.date.startsWith(`${view.year}-`));
}

function renderAll() {
  renderYears();
  renderCards();
  renderTotals();
  renderFilters();
  renderList();
  renderSuggestions();
}

function renderYears() {
  const ys = years();
  el.year.replaceChildren(...ys.map((y) => new Option(y, y)));
  el.year.value = view.year;
}

/** @param {string} label @param {string} value @param {string} [note] @param {boolean} [warn] @param {() => void} [onClick] */
function card(label, value, note = "", warn = false, onClick) {
  const c = document.createElement(onClick ? "button" : "div");
  c.className = "stat";
  if (onClick) {
    /** @type {HTMLButtonElement} */ (c).type = "button";
    c.addEventListener("click", onClick);
  }
  c.classList.toggle("is-warn", warn);
  const l = document.createElement("span");
  l.className = "stat-label";
  l.textContent = label;
  const v = document.createElement("span");
  v.className = "stat-value";
  v.textContent = value;
  c.append(l, v);
  if (note) {
    const n = document.createElement("span");
    n.className = "stat-note";
    n.textContent = note;
    c.append(n);
  }
  return c;
}

function renderCards() {
  const s = summarize(data.expenses, view.year);
  el.yearNote.textContent = s.count ? `${s.count} ${s.count === 1 ? "expense" : "expenses"} in ${view.year}` : `Nothing in ${view.year} yet.`;
  const filterTo = (cat) => () => {
    view.category = cat;
    view.shown = LIST_PAGE;
    renderFilters();
    renderList();
    el.list.closest(".panel").scrollIntoView({ behavior: "smooth", block: "start" });
  };
  el.cards.replaceChildren(
    card("Business expenses", formatMoney(s.expenses), "Schedule C, Part II"),
    card("Cost of goods sold", formatMoney(s.cogs), "Inventory and materials, Part III"),
    card("Total", formatMoney(s.total), s.personal ? `Plus ${formatMoney(s.personal)} marked personal, not counted` : ""),
    card("Need a category", String(s.needsCategory), s.needsCategory ? "Click to show them" : "All sorted", s.needsCategory > 0, s.needsCategory ? filterTo("uncategorized") : undefined),
  );
  if (s.missingReceipts) el.cards.append(card("No receipt, $75 or more", String(s.missingReceipts), "Keep receipts for these", true));
}

function renderTotals() {
  const s = summarize(data.expenses, view.year);
  const t = (tag, text, cls = "") => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    n.textContent = text;
    return n;
  };
  const head = document.createElement("thead");
  const hr = document.createElement("tr");
  hr.append(t("th", "Line"), t("th", "Category"), t("th", "Expenses", "num"), t("th", "Total", "num"));
  head.append(hr);
  const body = document.createElement("tbody");
  const ordered = Object.entries(s.byCategory)
    .filter(([, x]) => x.count)
    .sort(([a], [b]) => lineOrder(CATEGORIES[a].line) - lineOrder(CATEGORIES[b].line));
  for (const [id, x] of ordered) {
    const c = CATEGORIES[id];
    const tr = document.createElement("tr");
    tr.classList.toggle("is-muted", !c.line);
    tr.classList.toggle("is-warn", id === "uncategorized");
    const name = document.createElement("td");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "link-btn";
    b.textContent = c.label;
    b.title = `Show ${c.label} expenses`;
    b.addEventListener("click", () => {
      view.category = id;
      view.shown = LIST_PAGE;
      renderFilters();
      renderList();
    });
    name.append(b);
    tr.append(t("td", c.line ? `${c.line}` : "—"), name, t("td", String(x.count), "num"), t("td", formatMoney(x.cents), "num"));
    body.append(tr);
  }
  if (!ordered.length) {
    const tr = document.createElement("tr");
    const td = t("td", `Add an expense or import a statement to see ${view.year}'s totals.`, "empty");
    td.colSpan = 4;
    tr.append(td);
    body.append(tr);
  }
  const foot = document.createElement("tfoot");
  const fr = document.createElement("tr");
  const fl = t("td", "Total (Parts II and III)");
  fl.colSpan = 3;
  fr.append(fl, t("td", formatMoney(s.total), "num"));
  foot.append(fr);
  el.totals.replaceChildren(head, body, foot);
}

/** Sorts "8", "10", "16b", "24a", "27a", "36" in form order; no line goes last. @param {string} line */
function lineOrder(line) {
  if (!line) return 999;
  const m = /^(\d+)([a-z]?)$/.exec(line);
  return m ? Number(m[1]) * 2 + (m[2] ? m[2].charCodeAt(0) - 96 : 0) * 0.1 : 998;
}

function renderFilters() {
  const counts = {};
  for (const e of yearExpenses()) counts[e.category] = (counts[e.category] ?? 0) + 1;
  el.filterCat.replaceChildren(new Option("All categories", ""), ...Object.entries(CATEGORIES).filter(([id]) => counts[id]).map(([id, c]) => new Option(`${c.label} (${counts[id]})`, id)));
  if (view.category && !counts[view.category]) view.category = "";
  el.filterCat.value = view.category;
  el.filterMonth.replaceChildren(new Option("All months", ""), ...MONTH_NAMES.map((m, i) => new Option(m, String(i + 1).padStart(2, "0"))));
  el.filterMonth.value = view.month;
}

function filtered() {
  const q = view.search.trim().toLowerCase();
  return yearExpenses()
    .filter((e) => !view.category || e.category === view.category)
    .filter((e) => !view.month || e.date.slice(5, 7) === view.month)
    .filter((e) => !q || `${e.vendor} ${e.note} ${e.paidWith}`.toLowerCase().includes(q) || formatMoney(e.cents).includes(q))
    .sort((a, b) => b.date.localeCompare(a.date) || b.cents - a.cents);
}

function renderList() {
  const rows = filtered();
  const t = (tag, text, cls = "") => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    n.textContent = text;
    return n;
  };
  const head = document.createElement("thead");
  const hr = document.createElement("tr");
  hr.append(t("th", "Date"), t("th", "Paid to"), t("th", "Category"), t("th", "Amount", "num"), t("th", "Receipt"));
  head.append(hr);
  const body = document.createElement("tbody");
  for (const e of rows.slice(0, view.shown)) {
    const tr = document.createElement("tr");
    tr.classList.toggle("is-editing", editing === e);
    tr.classList.toggle("is-warn", e.category === "uncategorized");
    tr.tabIndex = 0;
    tr.title = "Click to edit";
    const vendor = t("td", e.vendor || "(no name)", "vendor");
    if (e.note) vendor.append(t("span", e.note, "row-note"));
    const catCell = document.createElement("td");
    const sel = document.createElement("select");
    sel.className = "cat-select";
    sel.setAttribute("aria-label", `Category for ${e.vendor || "this expense"} on ${e.date}`);
    for (const [id, c] of Object.entries(CATEGORIES)) sel.add(new Option(id === "uncategorized" ? "Choose…" : c.label, id));
    sel.value = e.category;
    sel.addEventListener("click", (ev) => ev.stopPropagation());
    sel.addEventListener("keydown", (ev) => ev.stopPropagation());
    sel.addEventListener("change", () => setCategory(e, sel.value));
    catCell.append(sel);
    const rc = document.createElement("td");
    if (e.receipt) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "link-btn";
      b.textContent = "View";
      b.setAttribute("aria-label", `View receipt for ${e.vendor || "this expense"}`);
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openReceipt(e.receipt);
      });
      rc.append(b);
    } else {
      rc.append(t("span", e.cents >= 7500 && e.category !== "personal" ? "Missing" : "—", e.cents >= 7500 && e.category !== "personal" ? "missing" : "muted"));
    }
    tr.append(t("td", formatDate(e.date), "date"), vendor, catCell, t("td", formatMoney(e.cents), "num"), rc);
    tr.addEventListener("click", () => editExpense(e));
    tr.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") editExpense(e);
    });
    body.append(tr);
  }
  if (!rows.length) {
    const tr = document.createElement("tr");
    const td = t("td", yearExpenses().length ? "Nothing matches." : "No expenses yet. Add one on the left, or import a statement.", "empty");
    td.colSpan = 5;
    tr.append(td);
    body.append(tr);
  }
  el.list.replaceChildren(head, body);
  el.listMore.replaceChildren();
  if (rows.length > view.shown) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "link-btn";
    b.textContent = `Show more (${rows.length - view.shown} more)`;
    b.addEventListener("click", () => {
      view.shown += LIST_PAGE;
      renderList();
    });
    el.listMore.append(b);
  }
}

/** @param {string} iso */
function formatDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${MONTH_NAMES[m - 1].slice(0, 3)} ${d}, ${y}`;
}

function renderSuggestions() {
  const byCount = (list) => {
    const m = new Map();
    for (const v of list) if (v) m.set(v, (m.get(v) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 200).map(([v]) => new Option(v));
  };
  el.vendors.replaceChildren(...byCount(data.expenses.map((e) => e.vendor)));
  el.paidList.replaceChildren(...byCount(data.expenses.map((e) => e.paidWith)));
}

el.year.addEventListener("change", () => {
  view.year = el.year.value;
  view.shown = LIST_PAGE;
  renderAll();
});
el.search.addEventListener("input", () => {
  view.search = el.search.value;
  view.shown = LIST_PAGE;
  renderList();
});
el.filterCat.addEventListener("change", () => {
  view.category = el.filterCat.value;
  view.shown = LIST_PAGE;
  renderList();
});
el.filterMonth.addEventListener("change", () => {
  view.month = el.filterMonth.value;
  view.shown = LIST_PAGE;
  renderList();
});

// ---------- Report (PDF) and tax export ----------

/** Builds the printable report for the year: totals, then every expense. */
function buildReport() {
  const s = summarize(data.expenses, view.year);
  const t = (tag, text, cls = "") => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    n.textContent = text;
    return n;
  };
  const page = document.createElement("article");
  page.className = "report";
  page.append(t("h1", `Business expenses, ${view.year}`), t("p", `${s.count} expenses · made with Tallyjay on ${formatDate(today())}`, "report-sub"));
  const totals = document.createElement("table");
  const th = document.createElement("tr");
  th.append(t("th", "Schedule C line"), t("th", "Category"), t("th", "Count", "num"), t("th", "Total", "num"));
  totals.append(th);
  for (const [id, x] of Object.entries(s.byCategory)
    .filter(([, v]) => v.count)
    .sort(([a], [b]) => lineOrder(CATEGORIES[a].line) - lineOrder(CATEGORIES[b].line))) {
    const c = CATEGORIES[id];
    const tr = document.createElement("tr");
    tr.append(t("td", c.line ? `Line ${c.line}` : "Not counted"), t("td", c.label), t("td", String(x.count), "num"), t("td", formatMoney(x.cents), "num"));
    totals.append(tr);
  }
  for (const [label, cents] of [
    ["Cost of goods sold (Part III)", s.cogs],
    ["Business expenses (Part II)", s.expenses],
    ["Total", s.total],
  ]) {
    const tr = document.createElement("tr");
    tr.className = "report-total";
    const l = t("td", label);
    l.colSpan = 3;
    tr.append(l, t("td", formatMoney(/** @type {number} */ (cents)), "num"));
    totals.append(tr);
  }
  page.append(totals, t("h2", "Every expense"));
  const list = document.createElement("table");
  const lh = document.createElement("tr");
  lh.append(t("th", "Date"), t("th", "Paid to"), t("th", "Category"), t("th", "Amount", "num"), t("th", "Receipt"));
  list.append(lh);
  for (const e of yearExpenses().sort((a, b) => a.date.localeCompare(b.date))) {
    const tr = document.createElement("tr");
    tr.append(t("td", e.date), t("td", e.note ? `${e.vendor} (${e.note})` : e.vendor), t("td", (CATEGORIES[e.category] ?? CATEGORIES.uncategorized).label), t("td", formatMoney(e.cents), "num"), t("td", e.receipt ? "Yes" : ""));
    list.append(tr);
  }
  page.append(list, t("p", "Not tax advice. Categories follow IRS Schedule C (Form 1040); check them with your tax preparer.", "report-sub"));
  return page;
}

let busy = false;
async function saveReport() {
  if (busy) return;
  busy = true;
  try {
    el.printRoot.replaceChildren(buildReport());
    const r = await window.api.savePdf("letter", `expenses-${view.year}`);
    setStatus(r.saved ? `Saved to ${r.path}` : "");
  } catch (err) {
    setStatus(`Couldn't save the report: ${err instanceof Error ? err.message : err}`, true);
  } finally {
    el.printRoot.replaceChildren();
    busy = false;
  }
}

async function exportTaxes() {
  if (busy) return;
  const rows = yearExpenses();
  if (!rows.length) return setStatus(`There are no expenses in ${view.year} to export.`, true);
  busy = true;
  try {
    await saveNow();
    const files = { [`expenses-${view.year}.csv`]: expensesCsv(data.expenses, view.year), [`summary-${view.year}.csv`]: summaryCsv(data.expenses, view.year) };
    const receipts = rows.map((e) => e.receipt).filter(Boolean);
    const r = await window.api.exportYear(Number(view.year), files, receipts);
    if (r.exported) setStatus(`Exported to ${r.folder}: 2 spreadsheets and ${r.copied} ${r.copied === 1 ? "receipt" : "receipts"}${r.missing ? ` (${r.missing} receipt files were missing)` : ""}.`, r.missing > 0);
  } catch (err) {
    setStatus(`Couldn't export: ${err instanceof Error ? err.message : err}`, true);
  } finally {
    busy = false;
  }
}

el.savePdf.addEventListener("click", saveReport);
el.exportBtn.addEventListener("click", exportTaxes);
el.openData.addEventListener("click", () => window.api.openDataFolder().catch((err) => setStatus(String(err?.message ?? err), true)));

function setStatus(text, isError = false) {
  el.status.textContent = text;
  el.status.classList.toggle("is-error", isError);
}

// Feedback menu: the main process opens a ready-made email in the user's mail app.
const feedbackMenu = $("feedback-menu");
feedbackMenu.addEventListener("click", async (e) => {
  const kind = e.target.closest("[data-feedback]")?.dataset.feedback;
  if (!kind) return;
  feedbackMenu.hidePopover();
  try {
    await window.api.feedback(kind);
    setStatus("Opening your email app… If nothing opens, write to support@ravenburst.com.");
  } catch (err) {
    setStatus(`Couldn't open your email app. Write to support@ravenburst.com. (${err instanceof Error ? err.message : err})`, true);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && editing && !e.defaultPrevented) {
    el.cancel.click();
    return;
  }
  if (!e.ctrlKey || e.altKey || e.shiftKey) return;
  if (e.key.toLowerCase() === "s") {
    e.preventDefault();
    saveReport();
  } else if (e.key.toLowerCase() === "n") {
    e.preventDefault();
    resetForm();
    el.amount.focus();
  }
});

// ---------- Start ----------

const ready = (async () => {
  resetForm(false);
  // Nothing can be added until the saved list is loaded (it would be replaced).
  el.form.inert = el.importBox.inert = true;
  try {
    const r = await window.api.load();
    data = r.data;
    loaded = true;
    if (r.problem) setStatus(r.problem, true);
  } catch (err) {
    setStatus(`Couldn't open your saved expenses: ${err instanceof Error ? err.message : err}. Nothing will be saved until Tallyjay is restarted.`, true);
  }
  el.form.inert = el.importBox.inert = !loaded;
  const ys = data.expenses.map((e) => e.date.slice(0, 4)).sort();
  if (ys.length && !ys.includes(view.year)) view.year = ys[ys.length - 1];
  renderAll();
  return true;
})();

// Test hooks for `npm run smoke`.
// @ts-ignore
window.__smokeReady = ready;
// @ts-ignore
window.__smokeAdd = async (f) => {
  resetForm();
  el.date.value = f.date;
  el.amount.value = f.amount;
  el.vendor.value = f.vendor;
  el.vendor.dispatchEvent(new Event("input"));
  if (f.category) {
    el.category.value = f.category;
    el.category.dispatchEvent(new Event("change"));
  }
  if (f.receipt) await attachReceipt(new File([new Uint8Array(f.receipt)], "receipt.png"));
  el.form.requestSubmit();
  return { count: data.expenses.length, error: el.error.textContent };
};
// @ts-ignore
window.__smokeImport = async (name, bytes, sign) => {
  await openStatement(new File([new Uint8Array(bytes)], name));
  if (sign) {
    el.importSign.value = sign;
    previewImport();
  }
  const preview = el.importPreview.textContent;
  addImported();
  return { preview, count: data.expenses.length, status: el.status.textContent };
};
// @ts-ignore
window.__smokeCategorize = (vendorPart, category) => {
  const e = data.expenses.find((x) => x.vendor.toLowerCase().includes(vendorPart) && x.category === "uncategorized");
  if (!e) return { changed: false };
  setCategory(e, category);
  return { changed: true, status: el.status.textContent };
};
// @ts-ignore
window.__smokeState = () => {
  const s = summarize(data.expenses, view.year);
  return { year: view.year, count: data.expenses.length, total: s.total, cogs: s.cogs, needs: s.needsCategory, receipts: data.expenses.filter((e) => e.receipt).length, csv: expensesCsv(data.expenses, view.year).split("\r\n").length - 2 };
};
// @ts-ignore
window.__smokeReport = () => {
  el.printRoot.replaceChildren(buildReport());
  return true;
};
// @ts-ignore
window.__smokeEndReport = () => el.printRoot.replaceChildren();
// @ts-ignore
window.__smokeFlush = () => saveNow().then(() => true);
