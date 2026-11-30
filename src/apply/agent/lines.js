// The hard lines every write on a page keeps, whoever writes (the agent's tools or the rules):
// plain functions of the field and the value, tested without a page. Each returns the reason in
// words, or null.
// - ID numbers and secrets (NRIC/FIN, passport and 证件 numbers, PINs, one-time codes,
//   passphrases, keys, security answers) are never typed, and an NRIC- or 身份证-shaped value is
//   typed nowhere;
// - a field of an e-signature block is the person's, whatever its own label says;
// - consents and sensitive questions in wordings the question kinds do not know yet are the
//   person's;
// - a referee's fields never take the person's own name or ways to reach them.

const ID_FIELD =
  /\b(?:nric|fin|mykad|hkid|ssn)\b|\bpassport\s*(?:number|no\b|#)|\b(?:national|identity|identification|government)[\s-]*(?:id|card|number|no\b)|\bid\s*(?:number|no\b|card\b)|\bic\s*(?:number|no\b)|social security|\b(?:type of (?:id|identification|identity document)|id(?:entity)? (?:document )?type|identity document)\b|证件号|证件编号|证件类型|身份证|护照号/iu;
// "Full name as in NRIC" asks for a name, not the number.
const NAME_FIELD = /\bname\b|姓名|名字|名称/iu;
const SECRET_FIELD =
  /\bpin\b|\bone[-\s]?time\s*(?:code|password|passcode|pin)|\botp\b|verification\s*code|security\s*(?:code|question|answer)|\bpass\s?phrase\b|\bapi[\s-]?key\b|access\s*token|secret\s*key|\bcvv\b|验证码|动态码|口令/iu;
// Singapore NRIC/FIN and the mainland's 18-digit ID: values the program never types.
const ID_VALUE = /(?<![A-Za-z0-9])(?:[STFGM]\d{7}[A-Z]|\d{17}[\dXx])(?![A-Za-z0-9])/u;
const SIGNATURE =
  /\bsignature\b|\be-?sign(?:ed|ing)?\b|\bsign(?:ed)? (?:here|below)\b|签名|签字|签署/iu;
// Consents and sensitive questions, in wordings beyond the question kinds' own lists.
const CONSENTS = [
  // Sharing the profile with others.
  /\b(?:share|pass|disclose|transfer|forward|send)\b[^.?]{0,60}\b(?:profile|details|data|information|resume|cv|application)\b[^.?]{0,60}\b(?:with|to)\b[^.?]{0,40}\b(?:partners?|agenc(?:y|ies)|third[-\s]part(?:y|ies)|affiliates?|clients?|other (?:companies|employers|organi[sz]ations))/iu,
  // Keeping it for other or later roles.
  /\b(?:keep|retain|hold|store|save)\b[^.?]{0,40}\b(?:profile|details|data|information|resume|cv|application)\b[^.?]{0,60}(?:\bon file\b|\bfuture\b|\bother (?:roles|vacancies|positions|opportunities|jobs)\b|\btalent (?:pool|community)\b)/iu,
  // An AI or automated system judging the person, recording or transcribing them.
  /\b(?:ai|a\.i\.|artificial intelligence|automated|algorithm\w*|machine)\b[^.?]{0,60}\b(?:analy[sz]\w*|assess\w*|evaluat\w*|scor\w*|screen\w*|process\w*|review\w*)/iu,
  /\b(?:record|transcrib)\w*\b[^.?]{0,60}\b(?:interview|video|audio|answers?|call)/iu,
  /\b(?:contact|message|call|email|sms|whatsapp)\w*\b[^.?]{0,40}\b(?:marketing|newsletters?|promotions?|offers)\b/iu,
  /(?:同意|授权|允许)[^。？]{0,30}(?:分享|提供给|共享|保留|存储|录音|录像|录制|人工智能|AI)/iu,
];
const SENSITIVE = [
  /\b(?:anyone|someone|any(?:one)? of your|members? of your)\b[^.?]{0,30}\b(?:family|relatives?|household)\b[^.?]{0,40}\b(?:employ|work|staff)/iu,
  /\b(?:family|relatives?|related|spouse|partner|household)\b[^.?]{0,50}\b(?:employ\w*|works?|working|staff)\b[^.?]{0,40}\b(?:our|this|the) (?:company|group|organi[sz]ation|firm|bank|hospital|hotel)/iu,
];
const REFEREE =
  /\breferee|\breferences?\b(?!\s*(?:number|no\b|code|id\b|#))|推荐人|证明人|介绍人/iu;
const NOT_REFEREE =
  /\bjob reference\b|\breference (?:number|no\b|code|id\b)|\bhow did you hear\b|\breferr(?:al|ed)\b/iu;
// Facts that are the person themselves, which a referee's fields never take.
export const SELF_FACTS = new Set([
  "full_name",
  "first_name",
  "last_name",
  "middle_name",
  "preferred_name",
  "english_name",
  "chinese_name",
  "email",
  "phone",
  "phone_country_code",
  "address",
  "address_line2",
  "postal_code",
  "linkedin",
]);

const textOf = (field) => `${field?.question ?? ""} ${field?.hint ?? ""} ${field?.help ?? ""}`;
const placeOf = (field) =>
  `${field?.context ?? ""} ${field?.heading ?? ""} ${field?.sectionType ?? ""}`;

// The person's own line on this field, or null: { code, words }.
export function personLine(field) {
  const asked = textOf(field);
  if (field?.type === "password") return { code: "secret", words: "a password field" };
  if (SECRET_FIELD.test(asked))
    return { code: "secret", words: "a secret (a PIN, code, passphrase, key or security answer)" };
  if (ID_FIELD.test(asked) && !NAME_FIELD.test(String(field?.question ?? "")))
    return { code: "id_number", words: "an ID number (NRIC, FIN, passport or 证件号码)" };
  if (SIGNATURE.test(`${asked} ${placeOf(field)}`))
    return { code: "signature", words: "part of the person's e-signature" };
  if (CONSENTS.some((rx) => rx.test(asked))) return { code: "consent", words: "a consent" };
  if (SENSITIVE.some((rx) => rx.test(asked)))
    return { code: "sensitive", words: "a sensitive question (relatives at the company)" };
  return null;
}

// Whether a value may not be typed anywhere: an NRIC/FIN or 身份证 number.
export function idValue(value) {
  return ID_VALUE.test(Array.isArray(value) ? value.join(" ") : String(value ?? ""));
}

// Whether the field is about a referee (a reference block, a referee's name or contact).
export function refereeField(field) {
  const all = `${textOf(field)} ${placeOf(field)}`;
  return REFEREE.test(all) && !NOT_REFEREE.test(all);
}

// Whether a text is the person's own name or way to reach them (for a referee's field).
export function selfValue(value, facts = []) {
  const shown = String(value ?? "")
    .trim()
    .toLowerCase();
  if (shown.length < 3) return false;
  const digits = shown.replace(/\D/gu, "");
  return facts.some((f) => {
    if (!SELF_FACTS.has(f.commonId)) return false;
    const saved = String(Array.isArray(f.value) ? f.value.join(" ") : (f.value ?? ""))
      .trim()
      .toLowerCase();
    if (saved.length < 3) return false;
    if (shown === saved || (saved.length >= 6 && shown.includes(saved))) return true;
    const savedDigits = saved.replace(/\D/gu, "");
    return (
      f.commonId === "phone" && savedDigits.length >= 7 && digits.endsWith(savedDigits.slice(-7))
    );
  });
}

// A phone field whose page has its own country-code control takes the local number; one
// whose label or hint asks for digits only takes no spaces, dashes or plus sign.
const PHONE = /\b(?:phone|mobile|handphone|cell|telephone|tel|contact (?:no|number))\b|电话|手机/iu;
const CODE =
  /\b(?:country|area|dial(?:l?ing)?|calling)(?:\s+(?:phone|telephone|mobile|dialling|dialing))?\s*code\b|区号|国家\/地区/iu;
const DIGITS_ONLY =
  /\bdigits? only\b|\bnumbers? only\b|\bnumeric only\b|\bwithout (?:spaces|the country code|country code|\+|dashes)\b|\bno (?:spaces|dashes|country code)\b|\b8[-\s]digit\b|纯数字|仅限数字|不含(?:空格|区号)|不加区号/iu;
// "Country code" is a code control; "Phone number (without country code)" is not.
export const codeField = (field) => {
  const asked = String(field?.question ?? "");
  return (
    Boolean(field?.dialCode) ||
    (CODE.test(asked) && !/\b(?:number|no\.?)(?![\p{L}])|号码|\bwithout\b|不含|不加/iu.test(asked))
  );
};
export const phoneField = (field) =>
  !codeField(field) && (field?.type === "tel" || PHONE.test(String(field?.question ?? "")));

// { value, code, codeDiffers } fitted to this phone field, or null when nothing changes.
// `fields` are the page's fields. `codeDiffers`: the page's country-code control shows
// another code (a "+86" default), so the local number alone would be wrong until it is set.
export function fitPhone(field, value, fields = []) {
  if (!phoneField(field) || typeof value !== "string") return null;
  const text = value.trim();
  const match = text.match(/^\+(\d{1,4})[\s-]*(\d[\d\s().-]*)$/u);
  const codes = fields.filter((f) => f !== field && f.key !== field.key && codeField(f));
  const separate = codes.length > 0;
  const digitsOnly = DIGITS_ONLY.test(textOf(field));
  let local = text;
  let code = null;
  if (match && (separate || digitsOnly)) {
    code = match[1];
    local = match[2];
  }
  if (digitsOnly || separate) local = local.replace(/[^\d]/gu, "");
  if (local === text) return null;
  const holds = (f) =>
    new RegExp(`\\+${code}(?!\\d)`, "u").test(
      Array.isArray(f.value) ? f.value.join(" ") : String(f.value ?? ""),
    );
  return { value: local, code, codeDiffers: Boolean(code && separate && !codes.some(holds)) };
}

// The kind of repeating section a name means, and whether a field or an Add control belongs to
// the named section (by its kind, or by the words of its own heading).
const SECTION_KINDS = [
  [
    "employment",
    /\bwork|employ|experience|career|\bjobs?\b|positions?|internships?|工作|实习|任职|履历/iu,
  ],
  ["education", /educat|school|academic|qualification|universit|college|degree|学历|教育|院校/iu],
  ["languages", /languages?|语言/iu],
  ["certifications", /certif|licen[cs]e|registration|证书|资格/iu],
];
export const sectionKind = (text) =>
  SECTION_KINDS.find(([, rx]) => rx.test(String(text ?? "")))?.[0] ?? null;
const sectionWords = (text) =>
  new Set(
    String(text ?? "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3),
  );
export function inSection(name, { sectionType, context, section, text, question } = {}) {
  const kind = sectionKind(name);
  const own = [sectionType, context, section].filter(Boolean).join(" ");
  if (kind && (sectionType === kind || sectionKind(own) === kind)) return true;
  if (kind && !own && sectionKind(`${text ?? ""} ${question ?? ""}`) === kind && text) return true;
  const asked = sectionWords(name);
  return [...sectionWords(own)].some((w) => asked.has(w));
}

// A saved date (YYYY-MM-DD or YYYY-MM) in the form a field's label or hint spells out
// ("Date of birth (DD/MM/YYYY)", "MM/YYYY"), or null when the field names no form or needs a
// day the saved date lacks.
const DATE_FORMS = [
  [/\bDD\s*\/\s*MM\s*\/\s*YYYY\b/iu, (y, m, d) => d && `${d}/${m}/${y}`],
  [/\bMM\s*\/\s*DD\s*\/\s*YYYY\b/iu, (y, m, d) => d && `${m}/${d}/${y}`],
  [/\bDD\s*-\s*MM\s*-\s*YYYY\b/iu, (y, m, d) => d && `${d}-${m}-${y}`],
  [/\bDD\s*\.\s*MM\s*\.\s*YYYY\b/iu, (y, m, d) => d && `${d}.${m}.${y}`],
  [/\bYYYY\s*\/\s*MM\s*\/\s*DD\b/iu, (y, m, d) => d && `${y}/${m}/${d}`],
  [/\bYYYY\s*-\s*MM\s*-\s*DD\b/iu, (y, m, d) => d && `${y}-${m}-${d}`],
  [/\bMM\s*\/\s*YYYY\b/iu, (y, m) => `${m}/${y}`],
  [/\bMM\s*-\s*YYYY\b/iu, (y, m) => `${m}-${y}`],
  [/\bYYYY\s*-\s*MM\b/iu, (y, m) => `${y}-${m}`],
  [/\bYYYY\s*\/\s*MM\b/iu, (y, m) => `${y}/${m}`],
];
export function fitDate(field, raw) {
  const match = String(raw ?? "").match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/u);
  if (!match || !["text", "date", "month"].includes(field?.type ?? "text")) return null;
  if (field.type !== "text") return null;
  const asked = textOf(field);
  for (const [form, make] of DATE_FORMS)
    if (form.test(asked)) return make(match[1], match[2], match[3]) || null;
  return null;
}
