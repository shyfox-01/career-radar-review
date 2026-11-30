// Builds the mainland city list (public/china-cities.js) and the place-name table that maps a
// job's location text to its city (src/domain/data/china-places.json) from the AreaCity
// dataset (MIT, https://github.com/xiangyuecn/AreaCity-JsSpider-StatsGov,
// src/采集到的数据/ok_data_level3.csv), kept under agent-notes/data/areacity/.
//
//   node scripts/build-china-cities.mjs [path/to/ok_data_level3.csv]
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as prettier from "prettier";

const here = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const SOURCE = process.argv[2] ?? here("../agent-notes/data/areacity/ok_data_level3.csv");
const LICENSE = here("../agent-notes/data/areacity/LICENSE");
const CITIES_OUT = here("../public/china-cities.js");
const PLACES_OUT = here("../src/domain/data/china-places.json");
const LICENSE_OUT = here("../src/domain/data/AREACITY-LICENSE");

// Taiwan, Hong Kong, Macau and the dataset's "abroad" entry are not mainland markets.
const OUTSIDE_MAINLAND = new Set(["71", "81", "82", "91"]);
const MUNICIPALITIES = new Set(["11", "12", "31", "50"]);
// English spellings shared by two cities; the far better-known one is what a listing means
// unless the location also names the other city's province.
const ENGLISH_PREFERRED = { suzhou: "苏州", fuzhou: "福州" };
// Official districts the dataset files under another one (Chongqing's 两江新区 covers them).
const OVERRIDES = [
  { id: "500105", pid: "5001", deep: "2", name: "江北", pinyin: "jiang bei", ext_name: "江北区" },
  { id: "500112", pid: "5001", deep: "2", name: "渝北", pinyin: "yu bei", ext_name: "渝北区" },
];
// Provincial capitals. With the municipalities, their districts are well enough known that a
// smaller city sharing a district's name ("朝阳", "Baoshan") is not assumed when it stands alone.
const CAPITALS = [
  "石家庄",
  "太原",
  "呼和浩特",
  "沈阳",
  "长春",
  "哈尔滨",
  "南京",
  "杭州",
  "合肥",
  "福州",
  "南昌",
  "济南",
  "郑州",
  "武汉",
  "长沙",
  "广州",
  "南宁",
  "海口",
  "成都",
  "贵阳",
  "昆明",
  "拉萨",
  "西安",
  "兰州",
  "西宁",
  "银川",
  "乌鲁木齐",
];
// Usual English province names where plain pinyin differs ("shanxi" is 山西).
const PROVINCE_ENGLISH = {
  陕西: ["shaanxi"],
  内蒙古: ["neimenggu", "innermongolia"],
  西藏: ["xizang", "tibet"],
};

function parseCsv(text) {
  const rows = [];
  for (const line of text.replace(/^﻿/u, "").split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const cells = [];
    let cell = "";
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") {
        cells.push(cell);
        cell = "";
      } else cell += ch;
    }
    cells.push(cell);
    rows.push(cells);
  }
  const [header, ...body] = rows;
  return body.map((cells) => Object.fromEntries(header.map((key, i) => [key, cells[i] ?? ""])));
}

const rows = parseCsv(readFileSync(SOURCE, "utf8"));
for (const row of OVERRIDES) if (!rows.some((known) => known.id === row.id)) rows.push(row);
const byId = new Map(rows.map((row) => [row.id, row]));
const provinceOf = (row) => (row.deep === "0" ? row : provinceOf(byId.get(row.pid)));

const provinces = rows.filter((row) => row.deep === "0" && !OUTSIDE_MAINLAND.has(row.id));
// A municipality is one city, though the dataset splits Chongqing into its urban and rural parts.
const cityOf = (row) => (MUNICIPALITIES.has(row.pid) ? byId.get(row.pid) : row);
const prefectures = rows.filter(
  (row) => row.deep === "1" && !OUTSIDE_MAINLAND.has(provinceOf(row).id),
);
const cities = [...new Set(prefectures.map(cityOf))];
const prefectureIds = new Set(prefectures.map((row) => row.id));
const districts = rows.filter((row) => row.deep === "2" && prefectureIds.has(row.pid));
// "海南" reads as the province, so Qinghai's 海南藏族自治州 keeps its full name.
const provinceShortNames = new Set(provinces.map((row) => row.name));
for (const city of cities)
  if (city.deep === "1" && provinceShortNames.has(city.name)) city.name = city.ext_name;

for (const name of CAPITALS)
  if (!cities.some((city) => city.name === name)) throw new Error(`No city named ${name}`);
const major = new Set([
  ...cities.filter((city) => city.deep === "0").map((city) => city.name),
  ...CAPITALS,
]);

const byKey = ([a], [b]) => a.localeCompare(b, "zh");
const sortedObject = (map, value = (item) => item) =>
  Object.fromEntries([...map].sort(byKey).map(([key, item]) => [key, value(item)]));
const add = (map, key, city) => {
  if (!key || key.length < 2) return;
  map.set(key, (map.get(key) ?? new Set()).add(city));
};
const joinPinyin = (value) => value.toLowerCase().replace(/[^a-z]/gu, "");

// City-level names: each city's short and full names.
const cityNames = new Map();
for (const city of cities)
  for (const name of [city.name, city.ext_name]) add(cityNames, name, city.name);
// District names (short, full, and "浦东" for "浦东新区") -> every city with such a district;
// the same for their pinyin, and separately for urban districts (区) only.
const districtNames = new Map();
const districtPinyin = new Map();
const urbanPinyin = new Map();
for (const district of districts) {
  const city = cityOf(byId.get(district.pid)).name;
  for (const name of [district.name, district.ext_name]) {
    add(districtNames, name, city);
    if (name.endsWith("新区") && name.length > 3) add(districtNames, name.slice(0, -2), city);
  }
  const key = joinPinyin(district.pinyin).replace(/(?<=.{4})xinqu$/u, "");
  add(districtPinyin, key, city);
  if (district.ext_name.endsWith("区")) add(urbanPinyin, key, city);
}
// Province names other than the municipalities, which are cities.
const provinceNames = new Map();
for (const province of provinces)
  if (!MUNICIPALITIES.has(province.id))
    for (const name of [province.name, province.ext_name]) provinceNames.set(name, province.name);

const placeCities = {};
for (const [name, seen] of [...cityNames].sort(byKey)) {
  if (seen.size > 1) throw new Error(`Two cities named ${name}`);
  // A province's own name ("吉林", "海南") means the province, not a city that shares it.
  if (!provinceNames.has(name)) placeCities[name] = [...seen][0];
}
// Standing alone, a smaller city's name that is also a district of a major city ("朝阳") is not
// read as either; after a city ("北京 朝阳") or a province ("辽宁朝阳") the context decides.
const clashes = (city, others) =>
  !major.has(city) && [...(others ?? [])].some((other) => other !== city && major.has(other));
const ambiguous = Object.entries(placeCities)
  .filter(([name, city]) => clashes(city, districtNames.get(name)))
  .map(([name]) => name);

const pinyinCities = new Map();
for (const city of cities) add(pinyinCities, joinPinyin(city.pinyin), city.name);
const pinyin = {};
for (const [key, seen] of [...pinyinCities].sort(([a], [b]) => a.localeCompare(b))) {
  const city = seen.size === 1 ? [...seen][0] : (ENGLISH_PREFERRED[key] ?? null);
  pinyin[key] = city && clashes(city, urbanPinyin.get(key)) ? null : city;
}
const provincePinyin = {};
for (const province of provinces)
  if (!MUNICIPALITIES.has(province.id))
    for (const key of PROVINCE_ENGLISH[province.name] ?? [joinPinyin(province.pinyin)])
      provincePinyin[key] = province.name;

const list = cities.map((city) => ({
  name: city.name,
  province: provinceOf(city).name,
  pinyin: city.pinyin,
}));

// Written in the repository's Prettier style so `npm run check` passes on regenerated files.
async function writeFormatted(path, text) {
  const options = (await prettier.resolveConfig(path)) ?? {};
  writeFileSync(path, await prettier.format(text, { ...options, filepath: path }));
}

mkdirSync(dirname(PLACES_OUT), { recursive: true });
await writeFormatted(
  PLACES_OUT,
  JSON.stringify({
    provinces: sortedObject(provinceNames),
    cities: placeCities,
    districts: sortedObject(districtNames, (seen) => [...seen]),
    ambiguous,
    pinyin,
    districtPinyin: sortedObject(districtPinyin, (seen) => [...seen]),
    provincePinyin,
  }),
);
copyFileSync(LICENSE, LICENSE_OUT);
await writeFormatted(
  CITIES_OUT,
  `// Mainland prefecture-level cities and municipalities for the city picker. Generated by
// scripts/build-china-cities.mjs from the AreaCity dataset (MIT, see THIRD_PARTY_NOTICES.md).
export const CHINA_CITIES = ${JSON.stringify(list)};\n`,
);

const englishClashes = Object.entries(pinyin).filter(([, city]) => city === null);
console.log(
  `${list.length} cities, ${Object.keys(placeCities).length} city names, ` +
    `${districtNames.size} district names; ambiguous alone: ${ambiguous.join(", ")}; ` +
    `ambiguous English: ${englishClashes.map(([key]) => key).join(", ")}`,
);
