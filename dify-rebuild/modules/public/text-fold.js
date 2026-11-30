// How names, questions and words are compared. Plain module, so the page can load it too.
// Some outputs are saved (company keys, custom type ids), so a change here changes what
// earlier saves match.

// Whitespace runs become one space; `max` cuts the result for a prompt or a stored label.
export const foldSpaces = (value, max = Infinity) =>
  String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, max);

// Accents and other combining marks removed: "Résumé" reads as "Resume".
export const stripMarks = (value) =>
  String(value ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "");

// Accents and case ignored, whitespace collapsed.
export const foldAccents = (value) => stripMarks(value).toLowerCase().replace(/\s+/gu, " ").trim();

// A role or company name: full-width letters and case ignored, whitespace collapsed.
export const foldName = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("en")
    .replace(/\s+/gu, " ")
    .trim();

// A company without its legal suffixes and punctuation, so "Acme Pte. Ltd." meets "ACME".
export const companyKey = (value) =>
  foldName(value)
    .replace(/\b(?:pte|ltd|limited|inc|llc|co|corporation|group|singapore|sg)\b/gu, "")
    .replace(/[^\p{L}\p{N}]/gu, "");

// Letters and digits only, for identity keys that ignore spacing and punctuation.
export const compactKey = (value = "") =>
  String(value)
    .normalize("NFKC")
    .toLocaleLowerCase("en")
    .replace(/[\s\p{P}\p{S}]+/gu, "");

// The words of a text, accents and case ignored, minus the stop words. A run of Chinese
// characters gives its two-character pieces, so "新加坡" meets "新加坡共和国"; a single
// letter is not a word unless it is a digit. `stem` cuts long words so "graduating" meets
// "graduation".
export function wordSet(
  value,
  {
    stop = new Set(),
    min = 2,
    shortDigits = true,
    hanSingle = true,
    stopPairs = false,
    stem = Infinity,
  } = {},
) {
  const out = new Set();
  for (const word of foldAccents(value).split(/[^\p{L}\p{N}]+/u)) {
    if (!word || stop.has(word)) continue;
    if (/^\p{Script=Han}+$/u.test(word)) {
      for (let i = 0; i + 1 < word.length; i++) {
        const piece = word.slice(i, i + 2);
        if (!(stopPairs && stop.has(piece))) out.add(piece);
      }
      if (hanSingle && word.length === 1) out.add(word);
      continue;
    }
    if (word.length < min && !(shortDigits && /\d/u.test(word))) continue;
    out.add(word.length > stem ? word.slice(0, stem) : word);
  }
  return out;
}
