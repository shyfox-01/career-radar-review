// The explanatory checks inside the agent's fill and choose: whether a value has the shape the
// field asks for, and whether a "current" question gets the current record. A failed check
// refuses that one act with the reason and what to do instead; it never stops the
// application, and the agent goes on with its other fields. Plain functions of the field, the
// value and the person's records, so they are tested without a page.
import { sectionCategory } from "../field.js";

const has = (pattern, text) => pattern.test(String(text ?? ""));
const LINK_FIELD =
  /\b(?:url|link|linkedin|github|gitlab|portfolio|website|web ?site|homepage|home page|blog|behance|dribbble|profile link)\b|网址|链接|主页|作品集/iu;
const LINK_VALUE = /^(?:https?:\/\/|www\.)\S+$|^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/iu;
const EMAIL_FIELD = /\be-?mail\b|邮箱|电子邮件|邮件地址/iu;
const EMAIL_VALUE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PHONE_FIELD =
  /\b(?:phone|mobile|cell|telephone|tel|contact (?:no|number)|whats ?app|country code|dial(?:ling|ing)? code|calling code)\b|电话|手机|联系方式|区号/iu;
const PHONE_VALUE = /^\+?[\d\s().-]{6,20}$/u;
const ADDRESS_FIELD =
  /\b(?:address|street|apartment|unit|block|building|postal|post ?code|zip|residential)\b|地址|邮编|邮政编码|住址/iu;
const POSTAL_FIELD = /\b(?:postal|post ?code|zip)\b|邮编|邮政编码/iu;
const POSTAL_VALUE = /^(?=.*\d)[A-Za-z0-9][A-Za-z0-9 -]{1,9}$/u;
const PREFERENCE_FIELD =
  /\b(?:prefer\w*|would you like|which (?:office|location|team|department|shift|ward)|choose (?:your|a) (?:office|location|team))\b|意向|希望|偏好/iu;
const CURRENT_FIELD =
  /\b(?:current(?:ly)?|present(?:ly)?|now)\b|\bmost recent\b|目前|现任|当前|现在/iu;
const LINK_FACTS = new Set(["linkedin", "portfolio"]);
const CONTACT_FACTS = new Set(["email", "phone"]);
const ADDRESS_FACTS = new Set(["address", "address_line2", "postal_code"]);
// Words that name a list fact's kind in a question.
const LIST_WORDS = {
  skills: /\bskills?\b|技能|专长/iu,
  languages: /\blanguages?\b|语言/iu,
  certifications: /\b(?:certifications?|certificates?|qualifications?|licen[cs]es?)\b|证书|资格/iu,
  location_preference: /\blocations?\b|地点/iu,
};

const text = (value) =>
  Array.isArray(value) ? value.join(", ") : typeof value === "string" ? value.trim() : "";

// What the field asks, in plain words for a refusal.
const wordsOf = (field) => JSON.stringify(String(field.question ?? "").slice(0, 120));

// The reason a saved fact's value may not go into this field, or null. `fact` is the bank's
// fact (commonId, value), `value` the text the program would write.
export function shapeRefusal(field, fact, value) {
  const question = `${field.question ?? ""} ${field.hint ?? ""} ${field.help ?? ""}`;
  const shown = text(value);
  const id = fact?.commonId ?? null;
  const linkField = field.type === "url" || has(LINK_FIELD, question);
  const emailField = field.type === "email" || has(EMAIL_FIELD, question);
  const phoneField = field.type === "tel" || has(PHONE_FIELD, question);
  const addressField = has(ADDRESS_FIELD, question);
  if (linkField && !(LINK_FACTS.has(id) || LINK_VALUE.test(shown)))
    return `${wordsOf(field)} asks for a link (a web address); the saved ${id ?? "value"} is not one. Use a saved link (LinkedIn, portfolio), or leave_to_person if none is saved.`;
  if (!linkField && LINK_FACTS.has(id) && !has(/\b(?:profile|page|site)\b/iu, question))
    return `The saved ${id} is a link; ${wordsOf(field)} does not ask for a link. Use the fact this question asks for.`;
  if ((id === "email" || EMAIL_VALUE.test(shown)) && !emailField)
    return `The saved value is an e-mail address; ${wordsOf(field)} does not ask for e-mail. Put it only where e-mail is asked.`;
  if (emailField && !linkField && !EMAIL_VALUE.test(shown) && id !== "email")
    return `${wordsOf(field)} asks for an e-mail address; the saved ${id ?? "value"} is not one. Use the saved email.`;
  if ((id === "phone" || id === "phone_country_code") && !phoneField)
    return `The saved ${id} is a phone number; ${wordsOf(field)} does not ask for a phone number. Put it only where a phone is asked.`;
  if (
    phoneField &&
    !linkField &&
    !emailField &&
    !CONTACT_FACTS.has(id) &&
    id !== "phone_country_code" &&
    !PHONE_VALUE.test(shown)
  )
    return `${wordsOf(field)} asks for a phone number; the saved ${id ?? "value"} is not one. Use the saved phone.`;
  if (POSTAL_FIELD.test(question) && id !== "postal_code" && !POSTAL_VALUE.test(shown))
    return `${wordsOf(field)} asks for a postal code; the saved ${id ?? "value"} ${JSON.stringify(shown.slice(0, 40))} is not one. Use the saved postal_code, or leave_to_person.`;
  if (ADDRESS_FACTS.has(id) && !addressField)
    return `The saved ${id} is part of an address; ${wordsOf(field)} does not ask for an address. Put address facts only into address or postal-code fields.`;
  if (Array.isArray(fact?.value) && LIST_WORDS[id] && !LIST_WORDS[id].test(question))
    return `The saved ${id} is a list of ${id.replace(/_/gu, " ")}; ${wordsOf(field)} does not name ${id.replace(/_/gu, " ")}. Use a list fact only where the question names it.`;
  if (PREFERENCE_FIELD.test(question) && fact?.kind && fact.kind !== "preference")
    return `${wordsOf(field)} asks what the person would prefer; a saved fact about them (${id}) is not their preference. Use a saved preference, or leave_to_person.`;
  return null;
}

// End-of-record facts per section: a record without one is the current one.
const RECORD_END = {
  employment: ["employment_end"],
  education: ["graduation", "expected_graduation"],
};

// For a question about the person's current school or job, the reason this record is not the
// current one, or null. A job is current when it has no end date; a school when it has no
// graduation date or one still to come (`today`, YYYY-MM-DD).
export function currentRefusal(field, fact, facts = [], { today = "" } = {}) {
  const section = sectionCategory(fact);
  if (!RECORD_END[section] || !CURRENT_FIELD.test(String(field.question ?? ""))) return null;
  // A field inside the record's own section is that record's: the page says which one.
  if (["education", "employment"].includes(field.sectionCategory)) return null;
  const same = (f) =>
    sectionCategory(f) === section && (f.repeatIndex ?? null) === (fact.repeatIndex ?? null);
  const end = facts.find((f) => same(f) && RECORD_END[section].includes(f.commonId));
  const endText = end ? String(Array.isArray(end.value) ? end.value[0] : (end.value ?? "")) : "";
  const ended =
    section === "employment"
      ? Boolean(endText)
      : end?.commonId === "graduation" &&
        endText &&
        endText < String(today).slice(0, endText.length);
  if (!ended) return null;
  const current = facts.filter(
    (f) =>
      f.commonId === fact.commonId &&
      sectionCategory(f) === section &&
      !facts.some(
        (e) =>
          sectionCategory(e) === section &&
          (e.repeatIndex ?? null) === (f.repeatIndex ?? null) &&
          (section === "employment"
            ? e.commonId === "employment_end" && e.value
            : e.commonId === "graduation" && String(e.value ?? "") < String(today).slice(0, 10)),
      ),
  );
  return `${wordsOf(field)} asks about the current ${section === "employment" ? "job" : "school"}; this ${fact.commonId} belongs to a record that ended (${endText}). ${current.length ? "Use the record with no end date." : "No current record is saved: leave_to_person (or answer from the resume with write_text if the page says what to put for none)."}`;
}
