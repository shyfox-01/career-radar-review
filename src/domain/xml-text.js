// XML 1.0 Char, with Unicode mode preserving valid surrogate pairs.
export const xmlText = (value) =>
  String(value ?? "").replace(
    /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,
    "",
  );
