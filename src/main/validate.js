// Checks on everything the window sends to the main process. No Electron
// imports here, so the tests can load it directly.

/** Page sizes for printing and PDFs, in microns. */
export const PAGE_SIZES = {
  letter: { width: 215900, height: 279400 },
  a4: { width: 210000, height: 297000 },
};

/**
 * Keeps a suggested file name to safe, ordinary characters.
 * @param {unknown} name
 */
export function safeFileName(name) {
  const base = typeof name === "string" ? name : "";
  const cleaned = base
    .replace(/\.pdf$/i, "")
    .replace(/[^\p{L}\p{N} ._()-]+/gu, "-")
    .replace(/^[ .-]+|[ .-]+$/g, "")
    .slice(0, 80);
  return `${cleaned || "expenses"}.pdf`;
}

/** @param {unknown} p @returns {{paper: keyof typeof PAGE_SIZES}} */
export function checkPrintPayload(p) {
  const paper = /** @type {any} */ (p)?.paper;
  if (!Object.hasOwn(PAGE_SIZES, paper)) throw new Error("Unknown paper size.");
  return { paper };
}

/** @param {unknown} p @returns {{paper: keyof typeof PAGE_SIZES, name: string}} */
export function checkSavePayload(p) {
  const { paper } = checkPrintPayload(p);
  return { paper, name: safeFileName(/** @type {any} */ (p)?.name) };
}
