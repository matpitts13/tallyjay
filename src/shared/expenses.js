// Expenses for a small selling business, sorted into the categories of the
// IRS Schedule C (Profit or Loss From Business). Amounts are whole cents.
// Pure functions: no DOM, no Electron, so the tests load this directly.

/**
 * @typedef {object} Expense
 * @property {string} id
 * @property {string} date YYYY-MM-DD
 * @property {number} cents always positive (money spent)
 * @property {string} vendor who was paid
 * @property {string} category an id from CATEGORIES
 * @property {string} note
 * @property {string} paidWith card, account or cash (optional)
 * @property {string|null} receipt file name in the receipts folder
 */

/**
 * @typedef {object} Category
 * @property {string} label
 * @property {string} line Schedule C line ("" = not deductible / needs review)
 * @property {"cogs"|"expense"|"none"} part Part III (cost of goods sold), Part II, or neither
 * @property {string} [hint]
 */

/** @type {Record<string, Category>} */
export const CATEGORIES = {
  uncategorized: { label: "Needs a category", line: "", part: "none" },
  inventory: { label: "Inventory bought to resell", line: "36", part: "cogs", hint: "Cost of goods sold, Part III" },
  materials: { label: "Materials for products you make", line: "38", part: "cogs", hint: "Cost of goods sold, Part III" },
  fees: { label: "Marketplace, payment and selling fees", line: "10", part: "expense" },
  shipping: { label: "Postage and shipping labels", line: "27a", part: "expense", hint: "Other expenses, listed in Part V" },
  supplies: { label: "Packaging and shipping supplies", line: "22", part: "expense" },
  advertising: { label: "Advertising and promoted listings", line: "8", part: "expense" },
  office: { label: "Office expense and software", line: "18", part: "expense" },
  utilities: { label: "Phone, internet and utilities", line: "25", part: "expense" },
  equipment: { label: "Equipment (printer, camera, tools)", line: "13", part: "expense", hint: "Depreciation or Section 179: check with your tax preparer" },
  vehicle: { label: "Car and truck", line: "9", part: "expense" },
  contract: { label: "Contract labor", line: "11", part: "expense" },
  insurance: { label: "Business insurance", line: "15", part: "expense" },
  interest: { label: "Business loan and card interest", line: "16b", part: "expense" },
  professional: { label: "Legal and professional services", line: "17", part: "expense" },
  rent: { label: "Rent for a studio or storage", line: "20b", part: "expense" },
  repairs: { label: "Repairs and maintenance", line: "21", part: "expense" },
  taxes: { label: "Licenses, permits and business taxes", line: "23", part: "expense" },
  travel: { label: "Business travel", line: "24a", part: "expense" },
  meals: { label: "Business meals", line: "24b", part: "expense", hint: "Usually only 50% is deductible" },
  education: { label: "Classes and education", line: "27a", part: "expense", hint: "Other expenses, listed in Part V" },
  other: { label: "Other business expenses", line: "27a", part: "expense", hint: "Other expenses, listed in Part V" },
  personal: { label: "Personal (not a business expense)", line: "", part: "none" },
};

export const MAX_CENTS = 100_000_000_00; // $100 million: anything bigger is a typo

// ---------- Money and dates ----------

/**
 * Reads money the way people and banks write it: "$1,234.56", "(12.50)",
 * "-12.50", "12.50-", "1.234,56", "€9". Returns signed cents, or null.
 * @param {unknown} v
 */
export function parseMoney(v) {
  let s = String(v ?? "").trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1).trim();
  }
  // A minus before the number ("-12", "$-12", "-$12") or after it ("12-").
  const lead = s.replace(/[\d.,].*$/, "");
  if (lead.includes("-") || /-\s*$/.test(s)) neg = !neg;
  s = s.replace(/^[^\d.,]+|[^\d.,]+$/g, "").replace(/[\s ']/g, "");
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let whole;
  if (lastDot >= 0 && lastComma >= 0) {
    // Both: the later one is the decimal point.
    whole = lastDot > lastComma ? s.replace(/,/g, "") : s.replace(/\./g, "").replace(",", ".");
  } else if (lastComma >= 0) {
    // "12,50" is a decimal comma; "1,250" and "1,250,000" are thousands.
    whole = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  } else if (lastDot >= 0 && /^\d{1,3}(\.\d{3}){2,}$/.test(s)) {
    whole = s.replace(/\./g, ""); // "1.250.000"
  } else {
    whole = s;
  }
  if (!/^\d*\.?\d*$/.test(whole) || (whole.match(/\./g) ?? []).length > 1) return null;
  const n = Number(whole);
  if (!Number.isFinite(n)) return null;
  const cents = Math.round(n * 100);
  if (cents > MAX_CENTS) return null;
  return neg ? -cents : cents;
}

/** @param {number} cents */
export function formatMoney(cents) {
  const sign = cents < 0 ? "-" : "";
  const a = Math.abs(Math.round(cents));
  const dollars = Math.floor(a / 100).toLocaleString("en-US");
  return `${sign}$${dollars}.${String(a % 100).padStart(2, "0")}`;
}

/** Cents as a plain number for spreadsheets ("1234.56"). @param {number} cents */
export function plainMoney(cents) {
  const sign = cents < 0 ? "-" : "";
  const a = Math.abs(Math.round(cents));
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * Reads a date as banks and people write it, US order first:
 * 2026-11-20, 11/20/2026, 11/20/26, 20.11.2026, Nov 20 2026, 20 Nov 2026.
 * @param {unknown} v
 * @param {"mdy"|"dmy"} [order] for slashed dates like 03/04/2026
 * @returns {string|null} YYYY-MM-DD
 */
export function parseDate(v, order = "mdy") {
  // Drops a time after an ISO date ("2026-11-20T08:00:00Z") or a spaced one ("11/20/2026 08:15").
  const s = String(v ?? "").trim().replace(/\s+/g, " ").replace(/^(\d{4}-\d{2}-\d{2})T\d.*$/, "$1").replace(/ \d{1,2}:\d{2}(:\d{2})?( ?[AP]M)?$/i, "");
  if (!s) return null;
  let y;
  let m;
  let d;
  let r;
  if ((r = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) [, y, m, d] = r.map(Number);
  else if ((r = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/.exec(s))) {
    const [a, b] = [Number(r[1]), Number(r[2])];
    y = Number(r[3]);
    [m, d] = order === "dmy" || a > 12 ? [b, a] : [a, b];
  } else if ((r = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(s))) {
    [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  } else if ((r = /^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$/.exec(s))) {
    m = MONTHS.indexOf(r[1].slice(0, 3).toLowerCase()) + 1;
    [d, y] = [Number(r[2]), Number(r[3])];
  } else if ((r = /^(\d{1,2}) ([A-Za-z]{3,9})\.?,? (\d{4})$/.exec(s))) {
    m = MONTHS.indexOf(r[2].slice(0, 3).toLowerCase()) + 1;
    [d, y] = [Number(r[1]), Number(r[3])];
  } else return null;
  if (y < 100) y += 2000;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1990 && y <= 2100)) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null; // 31 April and the like
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// ---------- Vendors and categories ----------

/**
 * A vendor name without the noise banks add ("SQ *", store numbers, cities),
 * so the same shop matches every time.
 * @param {string} s
 */
export function vendorKey(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/^(sq|tst|sp|pp|paypal|py|ach|pos|dbt|debit|purchase|card)\s*\*\s*/g, "")
    .replace(/[#*]\s*\d+|\b\d{3,}\b/g, " ")
    .replace(/[^a-z0-9& ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 3)
    .join(" ");
}

// First guesses for common seller vendors. The user's own choices always win.
const HINTS = [
  [/\b(usps|stamps com|pirate ship|pirateship|shippo|shipstation|ups|fedex|dhl|easypost|post office)\b/, "shipping"],
  [/\b(uline|ecoenclose|packlane|noissue|papermart|staples print)\b/, "supplies"],
  [/\b(ads|advertising|facebk|facebook|instagram|pinterest|promoted)\b/, "advertising"],
  [/\b(etsy|ebay|tiktok shop|shopify|square fee|stripe|paypal fee|amazon seller)\b/, "fees"],
  [/\b(adobe|canva|google workspace|gsuite|microsoft|dropbox|zoom|quickbooks|mailchimp|squarespace|wix|godaddy|namecheap|cloudflare)\b/, "office"],
  [/\b(verizon|at&t|att|t mobile|tmobile|comcast|xfinity|spectrum|cox)\b/, "utilities"],
  [/\b(shell|exxon|chevron|bp|valero|marathon|speedway|qt|quiktrip|circle k)\b/, "vehicle"],
];

/**
 * The category to suggest for a vendor: the user's earlier choice for that
 * vendor, then a built-in guess, then "uncategorized".
 * @param {string} vendor
 * @param {Record<string, string>} rules vendorKey → category
 */
export function suggestCategory(vendor, rules = {}) {
  const key = vendorKey(vendor);
  if (key && Object.hasOwn(rules, key) && Object.hasOwn(CATEGORIES, rules[key])) return rules[key];
  const text = ` ${key} `;
  for (const [re, cat] of HINTS) if (re.test(text)) return cat;
  return "uncategorized";
}

// ---------- Bank and card statements ----------

const BANK_FIELDS = {
  date: ["date", "transaction date", "trans date", "posted date", "posting date", "post date", "booking date", "value date"],
  vendor: ["description", "payee", "merchant", "name", "merchant name", "details", "transaction description", "memo", "narrative", "original description"],
  amount: ["amount", "transaction amount", "amount usd", "amount ($)"],
  debit: ["debit", "debits", "withdrawal", "withdrawals", "money out", "paid out", "debit amount", "charges"],
  credit: ["credit", "credits", "deposit", "deposits", "money in", "paid in", "credit amount", "payments"],
};

const norm = (h) => String(h ?? "").toLowerCase().replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Picks the date, description and amount columns of a bank or card export.
 * @param {string[]} headers
 * @returns {{date: string|null, vendor: string|null, amount: string|null, debit: string|null, credit: string|null}}
 */
export function guessBankMapping(headers) {
  /** @type {any} */
  const out = { date: null, vendor: null, amount: null, debit: null, credit: null };
  for (const [field, names] of Object.entries(BANK_FIELDS)) {
    for (const name of names) {
      const hit = headers.find((h) => norm(h) === name && !Object.values(out).includes(h));
      if (hit) {
        out[field] = hit;
        break;
      }
    }
  }
  return out;
}

/**
 * Turns statement rows into expenses: only money going out, skipping rows
 * already in the list (same date, amount and vendor).
 * With one Amount column, `outIs` says whether spending shows as negative
 * (most banks) or positive (most credit cards); "auto" picks whichever sign
 * is more common.
 * @param {{headers: string[], rows: string[][]}} table
 * @param {ReturnType<typeof guessBankMapping>} map
 * @param {{outIs?: "auto"|"negative"|"positive", order?: "mdy"|"dmy", rules?: Record<string,string>, existing?: Expense[], paidWith?: string}} opts
 */
export function expensesFromStatement(table, map, opts = {}) {
  const col = (name) => (name ? table.headers.indexOf(name) : -1);
  const di = col(map.date);
  const vi = col(map.vendor);
  const ai = col(map.amount);
  const dbi = col(map.debit);
  const cri = col(map.credit);
  if (di < 0 || (ai < 0 && dbi < 0)) return { expenses: [], skipped: { incoming: 0, duplicate: 0, unreadable: table.rows.length }, outIs: "negative" };

  let outIs = opts.outIs ?? "auto";
  if (ai >= 0 && outIs === "auto") {
    // Banks show spending as negative; cards show it as positive, with only
    // payments, refunds and credits negative. (Counting rows alone fails for
    // a business account with lots of payout deposits.)
    let neg = 0;
    let negLikePayments = 0;
    for (const r of table.rows) {
      const c = parseMoney(r[ai]);
      if (c == null || c >= 0) continue;
      neg++;
      if (/payment|thank you|autopay|refund|return|credit|reversal/i.test(vi >= 0 ? r[vi] : "")) negLikePayments++;
    }
    outIs = neg === 0 || negLikePayments * 2 >= neg ? "positive" : "negative";
  }

  // How many of each (date, amount, vendor) are already in the list: a
  // statement can hold two identical purchases, and both must come in.
  /** @type {Map<string, number>} */
  const have = new Map();
  for (const e of opts.existing ?? []) have.set(dupKey(e), (have.get(dupKey(e)) ?? 0) + 1);
  /** @type {Expense[]} */
  const expenses = [];
  const skipped = { incoming: 0, duplicate: 0, unreadable: 0 };
  for (const r of table.rows) {
    const date = parseDate(r[di], opts.order);
    let cents = null;
    if (ai >= 0) {
      const c = parseMoney(r[ai]);
      if (c != null) cents = outIs === "negative" ? -c : c;
    } else {
      const out = parseMoney(r[dbi]);
      const inn = cri >= 0 ? parseMoney(r[cri]) : null;
      if (out != null && out !== 0) cents = Math.abs(out);
      else if (inn != null && inn !== 0) cents = -Math.abs(inn);
    }
    if (!date || cents == null) {
      skipped.unreadable++;
      continue;
    }
    if (cents <= 0) {
      skipped.incoming++;
      continue;
    }
    const vendor = cleanText(vi >= 0 ? r[vi] : "", 120) || "(no description)";
    const e = { id: "", date, cents, vendor, category: suggestCategory(vendor, opts.rules), note: "", paidWith: cleanText(opts.paidWith, 60), receipt: null };
    const k = dupKey(e);
    const left = have.get(k) ?? 0;
    if (left > 0) {
      have.set(k, left - 1);
      skipped.duplicate++;
      continue;
    }
    expenses.push(e);
  }
  return { expenses, skipped, outIs };
}

/** @param {Pick<Expense, "date"|"cents"|"vendor">} e */
function dupKey(e) {
  return `${e.date}|${e.cents}|${vendorKey(e.vendor)}`;
}

// ---------- Totals and exports ----------

/**
 * Totals for one year, by category and by Schedule C line.
 * @param {Expense[]} list
 * @param {number|string} year
 */
export function summarize(list, year) {
  const y = String(year);
  const rows = list.filter((e) => e.date.startsWith(`${y}-`));
  /** @type {Record<string, {cents: number, count: number}>} */
  const byCategory = {};
  for (const id of Object.keys(CATEGORIES)) byCategory[id] = { cents: 0, count: 0 };
  for (const e of rows) {
    const c = byCategory[Object.hasOwn(CATEGORIES, e.category) ? e.category : "uncategorized"];
    c.cents += e.cents;
    c.count++;
  }
  /** @type {Record<string, number>} */
  const byLine = {};
  let cogs = 0;
  let expenses = 0;
  for (const [id, t] of Object.entries(byCategory)) {
    const cat = CATEGORIES[id];
    if (!t.cents || !cat.line) continue;
    byLine[cat.line] = (byLine[cat.line] ?? 0) + t.cents;
    if (cat.part === "cogs") cogs += t.cents;
    else expenses += t.cents;
  }
  return {
    year: y,
    count: rows.length,
    byCategory,
    byLine,
    cogs,
    expenses,
    total: cogs + expenses,
    needsCategory: byCategory.uncategorized.count,
    missingReceipts: rows.filter((e) => !e.receipt && e.category !== "personal" && e.cents >= 7500).length,
    personal: byCategory.personal.cents,
  };
}

/** @param {unknown} v */
function csvCell(v) {
  const s = String(v ?? "");
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** @param {unknown[][]} rows */
export function toCsv(rows) {
  // The byte-order mark makes Excel read accented vendor names correctly.
  return `﻿${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

/**
 * Every expense in a year, oldest first, for a spreadsheet or a tax preparer.
 * @param {Expense[]} list
 * @param {number|string} year
 */
export function expensesCsv(list, year) {
  const rows = list.filter((e) => e.date.startsWith(`${year}-`)).sort((a, b) => a.date.localeCompare(b.date));
  return toCsv([
    ["Date", "Vendor", "Category", "Schedule C line", "Amount", "Paid with", "Note", "Receipt"],
    ...rows.map((e) => {
      const c = CATEGORIES[e.category] ?? CATEGORIES.uncategorized;
      return [e.date, e.vendor, c.label, c.line, plainMoney(e.cents), e.paidWith, e.note, e.receipt ? `receipts/${e.receipt}` : ""];
    }),
  ]);
}

/**
 * The year's totals by category with their Schedule C lines.
 * @param {Expense[]} list
 * @param {number|string} year
 */
export function summaryCsv(list, year) {
  const s = summarize(list, year);
  const rows = [["Schedule C line", "Category", "Expenses", "Total"]];
  for (const [id, t] of Object.entries(s.byCategory)) {
    if (!t.count) continue;
    const c = CATEGORIES[id];
    rows.push([c.line ? `Line ${c.line}` : "Not deductible / review", c.label, String(t.count), plainMoney(t.cents)]);
  }
  rows.push([], ["", "Cost of goods sold (Part III)", "", plainMoney(s.cogs)], ["", "Other business expenses (Part II)", "", plainMoney(s.expenses)], ["", "Total", "", plainMoney(s.total)]);
  return toCsv(rows);
}

// ---------- Saved data ----------

/** @param {unknown} v @param {number} n */
function cleanText(v, n) {
  return typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, n) : "";
}

/** A short random id. */
export function newId() {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Receipt file names are always <16 hex>.<ext> (made by the app). */
export const RECEIPT_NAME = /^[0-9a-f]{16}\.(pdf|png|jpe?g|webp|gif|heic)$/;

/**
 * Makes saved data safe to use; drops anything malformed.
 * @param {unknown} v
 * @returns {{expenses: Expense[], rules: Record<string,string>}}
 */
export function cleanData(v) {
  const o = v && typeof v === "object" ? /** @type {any} */ (v) : {};
  const ids = new Set();
  /** @type {Expense[]} */
  const expenses = [];
  let dropped = 0;
  for (const e of Array.isArray(o.expenses) ? o.expenses.slice(0, 100000) : []) {
    const date = e && typeof e.date === "string" && parseDate(e.date) === e.date ? e.date : null;
    const cents = e && Number.isInteger(e.cents) && e.cents > 0 && e.cents <= MAX_CENTS ? e.cents : null;
    if (!date || cents == null) {
      dropped++;
      continue;
    }
    let id = typeof e.id === "string" && /^[0-9a-f]{16}$/.test(e.id) ? e.id : newId();
    if (ids.has(id)) id = newId();
    ids.add(id);
    expenses.push({
      id,
      date,
      cents,
      vendor: cleanText(e.vendor, 120),
      category: Object.hasOwn(CATEGORIES, e.category) ? e.category : "uncategorized",
      note: cleanText(e.note, 500),
      paidWith: cleanText(e.paidWith, 60),
      receipt: typeof e.receipt === "string" && RECEIPT_NAME.test(e.receipt) ? e.receipt : null,
    });
  }
  /** @type {Record<string,string>} */
  const rules = {};
  if (o.rules && typeof o.rules === "object") {
    for (const [k, c] of Object.entries(o.rules).slice(0, 5000)) if (typeof c === "string" && Object.hasOwn(CATEGORIES, c) && k.length <= 120) rules[k] = c;
  }
  return { expenses, rules, dropped };
}
