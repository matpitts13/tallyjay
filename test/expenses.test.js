import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readTable } from "../src/shared/csv.js";
import {
  CATEGORIES,
  cleanData,
  expensesCsv,
  expensesFromStatement,
  formatMoney,
  guessBankMapping,
  parseDate,
  parseMoney,
  suggestCategory,
  summarize,
  summaryCsv,
  toCsv,
  vendorKey,
} from "../src/shared/expenses.js";
import { addReceipt, exportYear, loadData, receiptPath, receiptType, saveData } from "../src/main/store.js";

const ex = (date, cents, vendor, category = "uncategorized", receipt = null) => ({ id: "", date, cents, vendor, category, note: "", paidWith: "", receipt });

describe("money", () => {
  it("reads the ways people and banks write amounts", () => {
    expect(parseMoney("12.50")).toBe(1250);
    expect(parseMoney("$1,234.56")).toBe(123456);
    expect(parseMoney("(45.00)")).toBe(-4500);
    expect(parseMoney("-23.40")).toBe(-2340);
    expect(parseMoney("$-12")).toBe(-1200);
    expect(parseMoney("-$12")).toBe(-1200);
    expect(parseMoney("12.00-")).toBe(-1200);
    expect(parseMoney("1.234,56")).toBe(123456);
    expect(parseMoney("12,50")).toBe(1250);
    expect(parseMoney("1,250")).toBe(125000);
    expect(parseMoney("€9")).toBe(900);
    expect(parseMoney("")).toBeNull();
    expect(parseMoney("abc")).toBeNull();
    expect(parseMoney("1.2.3")).toBeNull();
  });

  it("formats dollars", () => {
    expect(formatMoney(123456)).toBe("$1,234.56");
    expect(formatMoney(5)).toBe("$0.05");
    expect(formatMoney(-1200)).toBe("-$12.00");
  });
});

describe("dates", () => {
  it("reads US, ISO, dotted and written dates", () => {
    expect(parseDate("2026-11-20")).toBe("2026-11-20");
    expect(parseDate("11/20/2026")).toBe("2026-11-20");
    expect(parseDate("3/4/26")).toBe("2026-03-04");
    expect(parseDate("3/4/26", "dmy")).toBe("2026-04-03");
    expect(parseDate("20/11/2026")).toBe("2026-11-20"); // day can't be the month
    expect(parseDate("20.11.2026")).toBe("2026-11-20");
    expect(parseDate("Nov 20, 2026")).toBe("2026-11-20");
    expect(parseDate("20 November 2026")).toBe("2026-11-20");
    expect(parseDate("2026-11-20T08:00:00Z")).toBe("2026-11-20");
    expect(parseDate("OCT 20, 2026")).toBe("2026-10-20"); // capital T in a month name
    expect(parseDate("AUGUST 5 2026")).toBe("2026-08-05");
    expect(parseDate("11/20/2026 08:15 PM")).toBe("2026-11-20");
  });

  it("rejects impossible dates", () => {
    expect(parseDate("04/31/2026")).toBeNull();
    expect(parseDate("13/13/2026")).toBeNull();
    expect(parseDate("soon")).toBeNull();
  });
});

describe("vendors and categories", () => {
  it("matches the same shop however the bank writes it", () => {
    expect(vendorKey("JOANN STORES #1234")).toBe(vendorKey("JOANN STORES #5678"));
    expect(vendorKey("SQ *MAPLE CRAFT FAIR")).toBe("maple craft fair");
  });

  it("guesses common seller vendors and prefers the user's own choice", () => {
    expect(suggestCategory("USPS PO 4812")).toBe("shipping");
    expect(suggestCategory("PIRATESHIP.COM")).toBe("shipping");
    expect(suggestCategory("ULINE *SHIP SUPPLIES")).toBe("supplies");
    expect(suggestCategory("ETSY.COM - ADS")).toBe("advertising");
    expect(suggestCategory("ETSY.COM - FEES")).toBe("fees");
    expect(suggestCategory("ADOBE *CREATIVE CLD")).toBe("office");
    expect(suggestCategory("Joann Stores")).toBe("uncategorized");
    expect(suggestCategory("JOANN STORES #9", { "joann stores": "materials" })).toBe("materials");
  });
});

describe("statements", () => {
  const bank = readTable("Posting Date,Description,Amount\n11/03/2026,USPS PO 4812,-23.40\n11/04/2026,ETSY DEPOSIT,412.88\n11/05/2026,JOANN #1,-61.17\nbad,row,\n");
  const card = readTable("Date,Description,Amount\n10/02/2026,ULINE,142.30\n10/09/2026,PAYMENT THANK YOU,-500.00\n10/14/2026,ADOBE,59.99\n");

  it("finds the columns", () => {
    expect(guessBankMapping(bank.headers)).toMatchObject({ date: "Posting Date", vendor: "Description", amount: "Amount" });
    expect(guessBankMapping(["Date", "Payee", "Debit", "Credit"])).toMatchObject({ vendor: "Payee", debit: "Debit", credit: "Credit", amount: null });
  });

  it("keeps money going out from a bank (negative) and a card (positive)", () => {
    const b = expensesFromStatement(bank, guessBankMapping(bank.headers));
    expect(b.outIs).toBe("negative");
    expect(b.expenses.map((e) => [e.date, e.cents, e.category])).toEqual([
      ["2026-11-03", 2340, "shipping"],
      ["2026-11-05", 6117, "uncategorized"],
    ]);
    expect(b.skipped).toEqual({ incoming: 1, duplicate: 0, unreadable: 1 });
    const c = expensesFromStatement(card, guessBankMapping(card.headers));
    expect(c.outIs).toBe("positive");
    expect(c.expenses.map((e) => e.cents)).toEqual([14230, 5999]);
    expect(c.skipped.incoming).toBe(1);
  });

  it("reads separate money-out and money-in columns", () => {
    const t = readTable("Date,Payee,Debit,Credit\n2026-01-02,Shop,10.00,\n2026-01-03,Refund,,5.00\n");
    const r = expensesFromStatement(t, guessBankMapping(t.headers));
    expect(r.expenses.map((e) => e.cents)).toEqual([1000]);
    expect(r.skipped.incoming).toBe(1);
  });

  it("keeps two identical purchases from one statement", () => {
    const t = readTable("Date,Description,Amount\n11/03/2026,USPS,-4.63\n11/03/2026,USPS,-4.63\n");
    const r = expensesFromStatement(t, guessBankMapping(t.headers));
    expect(r.expenses).toHaveLength(2);
    // Importing it again adds neither; one already there means one new.
    expect(expensesFromStatement(t, guessBankMapping(t.headers), { existing: r.expenses }).expenses).toHaveLength(0);
    expect(expensesFromStatement(t, guessBankMapping(t.headers), { existing: [r.expenses[0]] }).expenses).toHaveLength(1);
  });

  it("isn't fooled by a business account with more deposits than purchases", () => {
    const t = readTable("Date,Description,Amount\n11/01/2026,ETSY PAYOUT,120.00\n11/02/2026,ETSY PAYOUT,80.00\n11/03/2026,TIKTOK PAYOUT,60.00\n11/04/2026,USPS,-23.40\n");
    const r = expensesFromStatement(t, guessBankMapping(t.headers));
    expect(r.outIs).toBe("negative");
    expect(r.expenses.map((e) => e.vendor)).toEqual(["USPS"]);
  });

  it("skips anything already in the list", () => {
    const first = expensesFromStatement(bank, guessBankMapping(bank.headers)).expenses;
    const again = expensesFromStatement(bank, guessBankMapping(bank.headers), { existing: first });
    expect(again.expenses).toEqual([]);
    expect(again.skipped.duplicate).toBe(2);
  });
});

describe("totals", () => {
  const list = [
    ex("2026-01-05", 10000, "Uline", "supplies", "0123456789abcdef.png"),
    ex("2026-02-01", 5000, "Supplier", "inventory"),
    ex("2026-02-02", 2500, "USPS", "shipping"),
    ex("2026-02-03", 1000, "Class", "education"),
    ex("2026-03-01", 3000, "Lunch", "personal"),
    ex("2026-03-02", 8000, "Mystery"),
    ex("2025-12-31", 99900, "Last year", "supplies"),
  ];

  it("adds up one year by category, line and part", () => {
    const s = summarize(list, 2026);
    expect(s.count).toBe(6);
    expect(s.cogs).toBe(5000);
    expect(s.expenses).toBe(13500);
    expect(s.total).toBe(18500);
    expect(s.byLine["27a"]).toBe(3500); // postage + education share "other expenses"
    expect(s.needsCategory).toBe(1);
    expect(s.personal).toBe(3000);
    expect(s.missingReceipts).toBe(1); // the $80 uncategorized one; the $100 Uline one has a receipt
  });

  it("every category with a line is in Part II or III", () => {
    for (const c of Object.values(CATEGORIES)) expect(c.line ? c.part !== "none" : c.part === "none").toBe(true);
  });

  it("exports spreadsheets", () => {
    const csv = expensesCsv(list, 2026).split("\r\n");
    expect(csv[0]).toBe("﻿Date,Vendor,Category,Schedule C line,Amount,Paid with,Note,Receipt");
    expect(csv[1]).toBe("2026-01-05,Uline,Packaging and shipping supplies,22,100.00,,,receipts/0123456789abcdef.png");
    expect(csv).toHaveLength(8); // heading + 6 + trailing blank
    expect(summaryCsv(list, 2026)).toContain(",Total,,185.00");
  });

  it("stops spreadsheet formulas sneaking in through a vendor name", () => {
    expect(toCsv([["=HYPERLINK(1)", "-12.50", "a,b", 'say "hi"']])).toBe(`﻿'=HYPERLINK(1),-12.50,"a,b","say ""hi"""\r\n`);
  });
});

describe("saved data", () => {
  it("drops anything malformed", () => {
    const d = cleanData({
      expenses: [
        { id: "0123456789abcdef", date: "2026-01-01", cents: 100, vendor: "A", category: "nope", receipt: "../evil.exe" },
        { date: "yesterday", cents: 100 },
        { date: "2026-01-01", cents: -5 },
        { id: "0123456789abcdef", date: "2026-01-02", cents: 200 },
        { date: "2026-13-45", cents: 100 },
      ],
      rules: { a: "supplies", b: "made-up" },
    });
    expect(d.expenses).toHaveLength(2);
    expect(d.expenses[0]).toMatchObject({ category: "uncategorized", receipt: null });
    expect(d.expenses[1].id).not.toBe("0123456789abcdef"); // duplicate ids get a new one
    expect(d.rules).toEqual({ a: "supplies" });
    expect(d.dropped).toBe(3);
  });
});

describe("store", () => {
  let dir = "";
  const tmp = async () => (dir = await fs.mkdtemp(path.join(os.tmpdir(), "tallyjay-")));
  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  it("saves, keeps a daily copy, and loads", async () => {
    await tmp();
    expect((await loadData(dir)).data.expenses).toEqual([]);
    await saveData(dir, { expenses: [ex("2026-01-01", 100, "A", "supplies")], rules: {} });
    await saveData(dir, { expenses: [ex("2026-01-01", 100, "A", "supplies"), ex("2026-01-02", 200, "B")], rules: {} });
    const back = await loadData(dir);
    expect(back.data.expenses.map((e) => e.cents)).toEqual([100, 200]);
    expect((await fs.readdir(path.join(dir, "backups"))).length).toBe(1);
  });

  it("moves an unreadable file aside instead of losing it", async () => {
    await tmp();
    await fs.writeFile(path.join(dir, "tallyjay-data.json"), "{not json");
    const r = await loadData(dir);
    expect(r.problem).toMatch(/couldn't be read/);
    expect((await fs.readdir(dir)).some((f) => f.includes("unreadable"))).toBe(true);
  });

  it("stores receipts by their real type and refuses anything else", async () => {
    await tmp();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const name = await addReceipt(dir, png);
    expect(name).toMatch(/^[0-9a-f]{16}\.png$/);
    expect(receiptType(new TextEncoder().encode("%PDF-1.7"))).toBe("pdf");
    await expect(addReceipt(dir, new TextEncoder().encode("MZ executable"))).rejects.toThrow(/PDF or a photo/);
    expect(() => receiptPath(dir, "../../secrets.txt")).toThrow();
  });

  it("exports a year folder with receipts, never overwriting an earlier one", async () => {
    await tmp();
    const r1 = await addReceipt(dir, new TextEncoder().encode("%PDF-1.4 test"));
    const out = path.join(dir, "out");
    await fs.mkdir(out);
    const a = await exportYear(dir, out, { year: 2026, files: { "expenses-2026.csv": "x" }, receipts: [r1, "ffffffffffffffff.png"] });
    expect(a).toMatchObject({ copied: 1, missing: 1 });
    const b = await exportYear(dir, out, { year: 2026, files: { "expenses-2026.csv": "y" }, receipts: [] });
    expect(path.basename(b.folder)).toBe("Tallyjay 2026 expenses (2)");
    await expect(exportYear(dir, out, { year: 2026, files: { "../evil.csv": "x" } })).rejects.toThrow();
  });
});
