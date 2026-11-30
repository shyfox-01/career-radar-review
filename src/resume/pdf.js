// Opens a PDF for reading its text, with unpdf's own PDF.js build (no native canvas module).
// A Chinese font left out of the file is read through PDF.js' predefined character maps (GBK,
// UCS-2 …), copied from pdfjs-dist 6.5.438, the version unpdf 2.2.2 bundles, into pdfjs-cmaps/.
import path from "node:path";
import { fileURLToPath } from "node:url";

// PDF.js wants the folder with a trailing "/", on Windows too.
const CMAPS = `${path.join(path.dirname(fileURLToPath(import.meta.url)), "pdfjs-cmaps")}/`;

export async function openPdf(bytes) {
  const { getResolvedPDFJS } = await import("unpdf");
  const { getDocument } = await getResolvedPDFJS();
  const task = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    cMapUrl: CMAPS,
    cMapPacked: true,
  });
  try {
    return await task.promise;
  } catch (error) {
    // A file PDF.js cannot open (a password, damage) does not keep its bytes in memory.
    await task.destroy().catch(() => {});
    throw error;
  }
}

export async function closePdf(pdf) {
  await pdf?.loadingTask?.destroy().catch(() => {});
}
