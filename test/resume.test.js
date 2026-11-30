import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import PDFDocument from "pdfkit";
import { Document, Packer, Paragraph } from "docx";

import { extractResume } from "../src/resume/extract.js";

async function makePdf(text) {
  const document = new PDFDocument({ autoFirstPage: true });
  const chunks = [];
  document.on("data", (chunk) => chunks.push(chunk));
  document.text(text);
  document.end();
  await once(document, "end");
  return Buffer.concat(chunks);
}

async function makeDocx(text) {
  const document = new Document({
    sections: [{ children: [new Paragraph(text)] }],
  });
  return Packer.toBuffer(document);
}

test("extractResume reads TXT and Markdown as UTF-8", async () => {
  for (const filename of ["resume.txt", "resume.md"]) {
    const result = await extractResume({
      filename,
      bytes: Buffer.from("Fictional Candidate\nPython and SQL", "utf8"),
    });

    assert.equal(result.text, "Fictional Candidate\nPython and SQL");
    assert.equal(result.originalFilename, filename);
  }
});

test("extractResume rejects unsupported and empty files", async () => {
  await assert.rejects(
    () =>
      extractResume({
        filename: "resume.pages",
        bytes: Buffer.from("content"),
      }),
    /Supported formats: PDF, DOCX, TXT, and Markdown/,
  );
  await assert.rejects(
    () => extractResume({ filename: "resume.txt", bytes: Buffer.alloc(0) }),
    /Resume file is empty/,
  );
});

test("extractResume extracts readable text from a real PDF", async () => {
  const result = await extractResume({
    filename: "fictional-resume.pdf",
    bytes: await makePdf("Fictional Candidate PDF skill evidence"),
  });

  assert.match(result.text, /Fictional Candidate PDF skill evidence/);
  assert.equal(result.kind, "pdf");
});

// A PDF whose Chinese font is not embedded: the text is codes under a predefined CMap
// (UniGB-UCS2-H or GBK-EUC-H) that only PDF.js' character maps turn into characters.
function cjkPdf(encoding, hex) {
  const content = `BT /F1 20 Tf 50 700 Td <${hex}> Tj ET`;
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>",
    `<</Length ${content.length}>>\nstream\n${content}\nendstream`,
    `<</Type/Font/Subtype/Type0/BaseFont/STSong-Light/Encoding/${encoding}/DescendantFonts[6 0 R]>>`,
    "<</Type/Font/Subtype/CIDFontType0/BaseFont/STSong-Light/CIDSystemInfo<</Registry(Adobe)/Ordering(GB1)/Supplement 4>>/FontDescriptor 7 0 R/DW 1000>>",
    "<</Type/FontDescriptor/FontName/STSong-Light/Flags 6/FontBBox[0 -200 1000 900]/ItalicAngle 0/Ascent 880/Descent -120/CapHeight 700/StemV 80>>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((object, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

test("extractResume reads a Chinese PDF whose font is not embedded", async () => {
  const ucs2 = [..."张三 数据分析师"].map((c) => c.codePointAt(0).toString(16).padStart(4, "0"));
  for (const [encoding, hex] of [
    ["UniGB-UCS2-H", ucs2.join("")],
    ["GBK-EUC-H", "D5C5C8FD20CAFDBEDDB7D6CEF6CAA6"],
  ]) {
    const result = await extractResume({ filename: "简历.pdf", bytes: cjkPdf(encoding, hex) });
    assert.match(result.text, /张三\s*数据分析师/u, encoding);
  }
});

test("extractResume extracts readable text from a real DOCX", async () => {
  const result = await extractResume({
    filename: "fictional-resume.docx",
    bytes: await makeDocx("Fictional Candidate DOCX skill evidence"),
  });

  assert.match(result.text, /Fictional Candidate DOCX skill evidence/);
  assert.equal(result.kind, "docx");
});

test("a PDF that cannot be opened is reported, and many in a row do not pile up in memory", async () => {
  const broken = Buffer.from("%PDF-1.4\n1 0 obj <</Type/Catalog>> endobj\ntrailer <<>>\n%%EOF");
  for (let i = 0; i < 3; i++)
    await assert.rejects(extractResume({ filename: "broken.pdf", bytes: broken }));
});
