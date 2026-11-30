// A PDF resume's text in reading order, for chunking only. Plain text extraction reads a
// two-column page across both columns line by line; here each text item's position (from the
// PDF.js build bundled with unpdf) decides the order: when a page's text
// starts fall into two clusters far enough apart, the left column is read top to bottom, then
// the right one. The text other parts of the app use is unchanged.

import { closePdf, openPdf } from "./pdf.js";

export const LAYOUT_LIMITS = Object.freeze({
  // Two clusters at least this share of the page width apart, each with this share of items.
  columnGap: 0.15,
  columnShare: 0.25,
  // Items this close vertically (points) are on one line.
  lineTolerance: 2.5,
});

// Where a page splits into two columns, or null for one column.
export function columnSplit({ width, items }) {
  const xs = items
    .filter((i) => String(i.str ?? "").trim())
    .map((i) => i.x)
    .sort((a, b) => a - b);
  if (xs.length < 4 || !(width > 0)) return null;
  let best = null;
  for (let k = 1; k < xs.length; k++) {
    const gap = xs[k] - xs[k - 1];
    if (!best || gap > best.gap) best = { gap, at: (xs[k] + xs[k - 1]) / 2, left: k };
  }
  if (!best || best.gap <= width * LAYOUT_LIMITS.columnGap) return null;
  const left = best.left / xs.length;
  if (left < LAYOUT_LIMITS.columnShare || 1 - left < LAYOUT_LIMITS.columnShare) return null;
  return best.at;
}

// Items grouped into lines, top to bottom (pdf y grows upward), left to right in a line.
function linesOf(items) {
  const sorted = [...items]
    .filter((i) => String(i.str ?? "").trim())
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const item of sorted) {
    const line = lines.at(-1);
    if (line && Math.abs(line.y - item.y) <= LAYOUT_LIMITS.lineTolerance) line.items.push(item);
    else lines.push({ y: item.y, items: [item] });
  }
  return lines.map((l) =>
    l.items
      .sort((a, b) => a.x - b.x)
      .map((i) => String(i.str).trim())
      .join(" "),
  );
}

// One page's text in reading order, and whether it was read as two columns.
export function pageReadingOrder(page) {
  const split = columnSplit(page);
  if (split == null) return { text: linesOf(page.items).join("\n"), twoColumn: false };
  const left = page.items.filter((i) => i.x < split);
  const right = page.items.filter((i) => i.x >= split);
  return { text: [...linesOf(left), "", ...linesOf(right)].join("\n"), twoColumn: true };
}

// The text items of every page of a PDF, with positions. Null when pdf.js cannot give them.
export async function pdfTextItems(bytes) {
  let doc = null;
  try {
    doc = await openPdf(bytes);
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const width = page.getViewport({ scale: 1 }).width;
      const content = await page.getTextContent();
      pages.push({
        width,
        items: content.items
          .filter((i) => typeof i.str === "string" && Array.isArray(i.transform))
          .map((i) => ({ str: i.str, x: i.transform[4], y: i.transform[5] })),
      });
    }
    return pages;
  } catch {
    return null;
  } finally {
    await closePdf(doc);
  }
}

// A PDF resume's text in reading order: { text, twoColumn } or null when it cannot be read
// this way (then chunking uses the ordinary text).
export async function readingOrderText(bytes) {
  const pages = await pdfTextItems(bytes);
  if (!pages?.length) return null;
  const read = pages.map(pageReadingOrder);
  const text = read
    .map((p) => p.text)
    .join("\n\n")
    .trim();
  return text ? { text, twoColumn: read.some((p) => p.twoColumn) } : null;
}
