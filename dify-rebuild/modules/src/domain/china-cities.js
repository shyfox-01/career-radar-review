import { readFileSync } from "node:fs";
import { CHINA_CITIES } from "../../public/china-cities.js";

// Place names from the AreaCity dataset (scripts/build-china-cities.mjs). `cities` holds each
// city's own names, `districts` every district or county name with the cities that have one,
// `ambiguous` the city names that are not assumed when they stand alone ("朝阳"), `pinyin` and
// `districtPinyin` the same for English, and the province names in Chinese and English.
const TABLE = JSON.parse(
  readFileSync(new URL("./data/china-places.json", import.meta.url), "utf8"),
);
const CITY = new Map(Object.entries(TABLE.cities));
const DISTRICT = new Map(Object.entries(TABLE.districts));
const AMBIGUOUS = new Set(TABLE.ambiguous);
const PROVINCE = new Map(Object.entries(TABLE.provinces));
const PINYIN = new Map(Object.entries(TABLE.pinyin));
const DISTRICT_PINYIN = new Map(Object.entries(TABLE.districtPinyin));
const PROVINCE_PINYIN = new Map(Object.entries(TABLE.provincePinyin));
const PROVINCE_OF = new Map(CHINA_CITIES.map((city) => [city.name, city.province]));
const PINYIN_CITIES = new Map();
for (const city of CHINA_CITIES) {
  const key = city.pinyin.replace(/\s+/gu, "");
  PINYIN_CITIES.set(key, [...(PINYIN_CITIES.get(key) ?? []), city.name]);
}
const CITY_OR_DISTRICT = new Set([...CITY.keys(), ...DISTRICT.keys()]);
const LONGEST = Math.max(...[...CITY_OR_DISTRICT].map((name) => name.length));
const LONGEST_PROVINCE = Math.max(...[...PROVINCE.keys()].map((name) => name.length));

const ANYWHERE =
  /全国|远程|不限|多地|异地|多个城市|多城市|居家|在家办公|\b(?:remote|anywhere|nationwide|multiple locations)\b/iu;
// "北京等3城", "上海等地", "深圳等": the job is open in more places than the text names.
const MORE_PLACES =
  /\p{Script=Han}等\s*(?:[0-9一二三四五六七八九十两几多]+\s*个?\s*)?(?:城市?|地区?|地点|地|处|$|(?=[\s/,，、;；|｜)）]))/u;
// Separators between listed places. Within one listed part, spaces, dashes and dots separate a
// city from its district ("上海 浦东 张江") as well as from another city ("北京·上海").
const LIST = /[/／,，、;；|｜+＋&＆]+|\s+(?:and|or)\s+/iu;
const WEAK = /^[\s\-–—·•・:：_~～]+/u;
const NEXT_WEAK = /[\s\-–—·•・:：_~～]/u;
const CONNECTOR = /^(?:以及|或者|和|及|或|与)/u;
const PREFIX = /^(?:中国大陆|中国|全国|多地|异地)/u;

const unique = (items) => [...new Set(items.filter(Boolean))];

function longestAt(text, names, longest) {
  for (let length = Math.min(longest, text.length); length >= 2; length -= 1) {
    const name = text.slice(0, length);
    if (names.has(name)) return name;
  }
  return null;
}

// The city a place name means: within the province when one was named ("辽宁朝阳"), otherwise
// only when no other city could be meant.
function resolve(name, province) {
  const own = CITY.get(name);
  const candidates = unique([own, ...(DISTRICT.get(name) ?? [])]);
  if (province) {
    const inside = candidates.filter((city) => PROVINCE_OF.get(city) === province);
    if (inside.length) return inside.length === 1 ? inside[0] : null;
  }
  if (own) return AMBIGUOUS.has(name) ? null : own;
  return candidates.length === 1 ? candidates[0] : null;
}

// Reads one listed part of Chinese text from its start. The first place names the city; after
// it, a district of that city is skipped ("北京 海淀区 清河", "北京 朝阳") and only a city-level
// name adds another city ("北京 上海"). "和/及/或" start afresh ("上海和昆山").
const LANDMARK =
  /^(?:公园|广场|明珠|大厦|大道|大街|路|街|商场|商圈|中心|大学|学院|医院|机场|火车站|高铁站|站|塔)/u;

function readChinese(part) {
  const cities = [];
  let rest = part.replace(PREFIX, "");
  let current = null;
  let province = null;
  let fresh = true;
  while ((rest = rest.replace(WEAK, ""))) {
    if (current && CONNECTOR.test(rest)) {
      rest = rest.replace(CONNECTOR, "");
      fresh = true;
      continue;
    }
    const name = longestAt(rest, CITY_OR_DISTRICT, LONGEST);
    const provinceName = longestAt(rest, PROVINCE, LONGEST_PROVINCE);
    // A province only when no longer place starts here ("海南藏族自治州", "吉林市").
    if (provinceName && (!name || provinceName.length >= name.length)) {
      province = PROVINCE.get(provinceName);
      rest = rest.slice(provinceName.length);
      fresh = true;
      continue;
    }
    if (!name) {
      // Unknown words ("张江", "科技园") end the reading unless a place came before them.
      if (!current && !province) break;
      const next = rest.search(NEXT_WEAK);
      if (next < 0) break;
      rest = rest.slice(next);
      continue;
    }
    rest = rest.slice(name.length);
    // A place name run straight into a landmark word names the landmark, not the place:
    // 中山公园, 东方明珠, 中山路 are streets and sights in many cities.
    if (LANDMARK.test(rest)) {
      rest = rest.replace(LANDMARK, "");
      continue;
    }
    if (!fresh && current && (DISTRICT.get(name) ?? []).includes(current)) continue;
    if (!fresh && !CITY.has(name)) continue;
    const city = resolve(name, province);
    fresh = false;
    if (!city) continue;
    current = city;
    cities.push(city);
  }
  return cities;
}
const DISTRICT_WORD = /^(?:district|qu|county|xian|new|area|zone)$/u;

// English words of one part as readings: {key} for a city's name, {districtOf} for a
// "<name> District", {province} for a province.
function readEnglish(part) {
  const words =
    part
      .toLowerCase()
      .replace(/'/gu, "")
      .match(/[a-z]+/gu) ?? [];
  const readings = [];
  for (let i = 0; i < words.length; ) {
    let matched = 0;
    for (let count = Math.min(3, words.length - i); count >= 1 && !matched; count -= 1) {
      const key = words.slice(i, i + count).join("");
      const after = words[i + count] ?? "";
      if (DISTRICT_WORD.test(after) && DISTRICT_PINYIN.has(key)) {
        readings.push({ districtOf: DISTRICT_PINYIN.get(key) });
        matched = count + 1;
      } else if (PROVINCE_PINYIN.has(key) && !/^(?:city|shi)$/u.test(after)) {
        readings.push({ province: PROVINCE_PINYIN.get(key) });
        matched = count;
      } else if (PINYIN.has(key)) {
        readings.push({ key });
        matched = count;
      } else if (/^(?:city|shi)$/u.test(after) && PINYIN.has(`${key}shi`)) {
        // "Jilin City" is 吉林市, whose pinyin is "ji lin shi".
        readings.push({ key: `${key}shi` });
        matched = count + 1;
      }
    }
    i += matched || 1;
  }
  return readings;
}

// Joins the English readings of a whole location: a named province picks between cities that
// share a spelling ("Suzhou, Anhui"), a district goes to a city named beside it ("Baoshan
// District, Shanghai"), and a city name that is also a district of another named city is that
// district ("Chaoyang, Beijing").
function englishCities(readings, found) {
  const provinces = unique(readings.map((reading) => reading.province));
  const province = provinces.length === 1 ? provinces[0] : null;
  const pick = ({ key }) => {
    const inside = (PINYIN_CITIES.get(key) ?? []).filter(
      (city) => PROVINCE_OF.get(city) === province,
    );
    return inside.length === 1 ? inside[0] : PINYIN.get(key);
  };
  const named = readings
    .filter((reading) => reading.key)
    .map((reading) => ({ ...reading, city: pick(reading) }));
  const all = new Set([...found, ...named.map((reading) => reading.city).filter(Boolean)]);
  const cities = named
    .filter(
      ({ key, city }) =>
        city && !(DISTRICT_PINYIN.get(key) ?? []).some((other) => other !== city && all.has(other)),
    )
    .map((reading) => reading.city);
  for (const { districtOf } of readings.filter((reading) => reading.districtOf)) {
    if (districtOf.some((city) => all.has(city))) continue;
    const inside = province
      ? districtOf.filter((city) => PROVINCE_OF.get(city) === province)
      : districtOf;
    if (inside.length === 1) cities.push(inside[0]);
  }
  return cities;
}

export function chinaCitiesIn(location) {
  const text = String(location ?? "")
    .normalize("NFKC")
    .replace(/[[\]【】()（）〔〕<>《》「」]/gu, " ")
    .replace(/^\s*(?:工作)?(?:地点|城市|地址)\s*[:：]/u, "");
  const cities = [];
  const english = [];
  for (const part of text.split(LIST)) {
    const read = readChinese(part.trim());
    if (read.length) cities.push(...read);
    else english.push(...readEnglish(part));
  }
  cities.push(...englishCities(english, cities));
  return { cities: unique(cities), anywhere: ANYWHERE.test(text) || MORE_PLACES.test(text) };
}

const chosenCity = (name) => {
  const text = String(name ?? "").trim();
  return CITY.get(text) || text;
};

export function cityFits(job, chosenCities) {
  const chosen = new Set((chosenCities ?? []).map(chosenCity).filter(Boolean));
  if (!chosen.size || job?.market !== "CN") return true;
  const { cities, anywhere } = chinaCitiesIn(job.location);
  return anywhere || !cities.length || cities.some((city) => chosen.has(city));
}
