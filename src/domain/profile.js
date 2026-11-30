import { CHINA_CITIES } from "../../public/china-cities.js";
import { MONTHLY_PAY_LIMIT } from "../../public/place-pay.js";
import { chinaCitiesIn } from "./china-cities.js";

const SUPPORTED_MARKETS = new Set(["SG", "CN", "HK"]);
const CITY_NAMES = new Set(CHINA_CITIES.map((city) => city.name));
// Status in Singapore, which decides where a person can apply: some sources take
// applications only from citizens and permanent residents. A pass covers student, work and
// dependant passes; "none" means an employer would have to apply for one.
export const SINGAPORE_RESIDENCY = Object.freeze(["citizen", "pr", "pass", "none"]);

function cleanText(value, name, maxLength = 500, chineseLabel) {
  if (value == null) return "";
  if (typeof value !== "string")
    throw new TypeError(
      `${name} must be a string${chineseLabel ? ` / ${chineseLabel}必须是文字` : ""}`,
    );
  const text = value.trim().replace(/\s+/gu, " ");
  if (text.length > maxLength)
    throw new RangeError(
      `${name} is too long${chineseLabel ? ` / ${chineseLabel}最多 ${maxLength} 个字符` : ""}`,
    );
  return text;
}

function cleanList(value, name, maxItems = 30, chineseLabel) {
  if (value == null) return [];
  if (!Array.isArray(value))
    throw new TypeError(
      `${name} must be an array${chineseLabel ? ` / ${chineseLabel}必须是名单` : ""}`,
    );
  if (value.length > maxItems)
    throw new RangeError(
      `${name} has too many items${chineseLabel ? ` / ${chineseLabel}最多 ${maxItems} 家` : ""}`,
    );
  const seen = new Set();
  const result = [];
  for (const item of value) {
    const text = cleanText(item, `${name} item`, 200, chineseLabel && "公司名称");
    if (!text) continue;
    const key = text.normalize("NFKC").toLocaleLowerCase("en");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(text);
  }
  return result;
}

function cleanDate(value, name) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new TypeError(`${name} must use YYYY-MM-DD`);
  }
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new TypeError(`${name} is not a valid date`);
  }
  return value;
}

function cleanResidency(value) {
  if (value == null || value === "") return null;
  if (!SINGAPORE_RESIDENCY.includes(value)) {
    throw new RangeError("Unsupported singaporeResidency / 新加坡身份选项无效");
  }
  return value;
}

// A city name a later city list no longer has (merged or renamed) moves to the city the place
// table puts it in, or drops quietly; only a newly added unknown name is refused, so a stored
// choice can never make saves fail.
function currentCity(name) {
  const [city, ...others] = chinaCitiesIn(name).cities;
  return city && !others.length && CITY_NAMES.has(city) ? city : null;
}

function cleanCities(value, stored = []) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new TypeError("chinaCities must be an array / 城市必须是名单");
  if (value.length > 60) throw new RangeError("chinaCities has too many items / 城市最多选 60 个");
  const kept = new Set(
    (Array.isArray(stored) ? stored : []).map((item) => String(item ?? "").trim()),
  );
  const cities = [];
  for (const item of value) {
    const text = typeof item === "string" ? item.trim() : "";
    const name = CITY_NAMES.has(text) ? text : kept.has(text) ? currentCity(text) : undefined;
    if (name === undefined)
      throw new RangeError(`Unknown city: ${String(item).slice(0, 40)} / 城市不在列表中`);
    if (name && !cities.includes(name)) cities.push(name);
  }
  return cities;
}

// Each market's minimum is in its own currency; an empty entry means no limit.
function cleanMonthlyPay(value) {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value))
    throw new TypeError("minMonthlyPay must be an object / 最低月薪格式无效");
  const result = {};
  for (const [market, amount] of Object.entries(value)) {
    if (!Object.hasOwn(MONTHLY_PAY_LIMIT, market))
      throw new RangeError(`Unsupported market: ${market}`);
    if (amount == null || amount === "") continue;
    const number = typeof amount === "string" ? Number(amount.trim()) : amount;
    if (typeof number !== "number" || !Number.isFinite(number) || number < 1)
      throw new RangeError("Invalid minMonthlyPay / 最低月薪须为正数");
    if (number > MONTHLY_PAY_LIMIT[market])
      throw new RangeError(
        `minMonthlyPay is too high / 最低月薪不能超过 ${MONTHLY_PAY_LIMIT[market].toLocaleString("zh-CN")}`,
      );
    result[market] = Math.round(number);
  }
  return result;
}

// `previous` is the saved preferences: a city kept from them that the current list lacks is
// cleaned up quietly instead of refused.
export function normalizeCareerPreferences(input = {}, { previous } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("career preferences must be an object");
  }
  const markets = cleanList(input.markets, "markets", 3).map((market) => market.toUpperCase());
  for (const market of markets) {
    if (!SUPPORTED_MARKETS.has(market)) {
      throw new RangeError(`Unsupported market: ${market}`);
    }
  }
  const shortlistSize = input.shortlistSize ?? 100;
  const companyCap = input.companyCap ?? 3;
  const fullTimeBeforeGraduation = input.fullTimeBeforeGraduation ?? "graduate_only";
  if (![50, 100, 150, 200].includes(shortlistSize))
    throw new RangeError("Invalid shortlistSize / 清单大小须为 50、100、150 或 200");
  if (!Number.isInteger(companyCap) || companyCap < 0 || companyCap > 5)
    throw new RangeError("Invalid companyCap / 每家公司上限须为 0 到 5 的整数");
  if (!["graduate_only", "all", "none"].includes(fullTimeBeforeGraduation))
    throw new RangeError("Invalid fullTimeBeforeGraduation / 毕业前正式岗选项无效");
  return {
    preferredCompanies: cleanList(input.preferredCompanies, "preferredCompanies", 50, "关注的公司"),
    excludedCompanies: cleanList(input.excludedCompanies, "excludedCompanies", 50, "不看的公司"),
    shortlistSize,
    companyCap,
    fullTimeBeforeGraduation,
    graduationDate: cleanDate(input.graduationDate, "graduationDate"),
    internshipAvailableFrom: cleanDate(input.internshipAvailableFrom, "internshipAvailableFrom"),
    markets,
    industries: cleanList(input.industries, "industries"),
    roleInterests: cleanList(input.roleInterests, "roleInterests"),
    emphasizedSkills: cleanList(input.emphasizedSkills, "emphasizedSkills"),
    excludedWork: cleanList(input.excludedWork, "excludedWork"),
    careerNote: cleanText(input.careerNote, "careerNote", 4000),
    singaporeResidency: cleanResidency(input.singaporeResidency),
    chinaCities: cleanCities(input.chinaCities, previous?.chinaCities),
    minMonthlyPay: cleanMonthlyPay(input.minMonthlyPay),
  };
}

const CAREER_INPUT_FIELDS = [
  "graduationDate",
  "internshipAvailableFrom",
  "industries",
  "roleInterests",
  "emphasizedSkills",
  "excludedWork",
  "careerNote",
];

export function hasCareerPreferences(preferences = {}) {
  return CAREER_INPUT_FIELDS.some((field) => {
    const value = preferences?.[field];
    return Array.isArray(value)
      ? value.some((item) => typeof item === "string" && item.trim())
      : typeof value === "string" && Boolean(value.trim());
  });
}

// Saved preferences, read back: nothing stored in them is refused.
const storedPreferences = (preferences) =>
  normalizeCareerPreferences(preferences ?? {}, { previous: preferences ?? {} });

export function rolePreferencesChanged(previous, next) {
  const before = storedPreferences(previous);
  const after = storedPreferences(next);
  return [...CAREER_INPUT_FIELDS, "markets"].some(
    (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
  );
}

export function changeCompanyPreference(preferences, input) {
  const { company, action } = input ?? {};
  if (!["follow", "unfollow", "exclude", "restore"].includes(action))
    throw new TypeError("Invalid company action / 公司操作无效");
  const name = cleanText(company, "company", 200, "公司名称");
  if (!name) throw new TypeError("Company name is required / 请填写公司名称");
  const current = storedPreferences(preferences);
  const key = (value) => value.normalize("NFKC").toLocaleLowerCase("en");
  const target = key(name);
  const without = (values) => values.filter((value) => key(value) !== target);
  if (action === "follow" || action === "exclude") {
    current.preferredCompanies = without(current.preferredCompanies);
    current.excludedCompanies = without(current.excludedCompanies);
    current[action === "follow" ? "preferredCompanies" : "excludedCompanies"].push(name);
  } else {
    const field = action === "unfollow" ? "preferredCompanies" : "excludedCompanies";
    current[field] = without(current[field]);
  }
  return normalizeCareerPreferences(current);
}
