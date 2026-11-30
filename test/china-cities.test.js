import test from "node:test";
import assert from "node:assert/strict";
import { chinaCitiesIn, cityFits } from "../src/domain/china-cities.js";
import { CHINA_CITIES } from "../public/china-cities.js";

const cities = (location) => chinaCitiesIn(location).cities;

test("site location formats name their city", () => {
  for (const [location, expected] of [
    ["北京 海淀区 清河", ["北京"]],
    ["上海 浦东新区 临港", ["上海"]],
    ["上海 浦东 张江", ["上海"]],
    ["【 上海-浦东新区 】", ["上海"]],
    ["【 上海 】", ["上海"]],
    ["[北京·朝阳门]", ["北京"]],
    ["杭州", ["杭州"]],
    ["上海市", ["上海"]],
    ["浦东新区", ["上海"]],
    ["苏州·昆山", ["苏州"]],
    ["江苏省苏州市昆山市", ["苏州"]],
    ["广东深圳南山", ["深圳"]],
    ["重庆 渝中区", ["重庆"]],
    ["延边", ["延边"]],
    ["北京/上海/深圳", ["北京", "上海", "深圳"]],
    ["上海、上海、杭州", ["上海", "杭州"]],
    ["上海, China", ["上海"]],
    ["工作地点：杭州", ["杭州"]],
  ])
    assert.deepEqual(chinaCitiesIn(location), { cities: expected, anywhere: false }, location);
});

test("districts and county-level cities belong to their city", () => {
  assert.deepEqual(cities("昆山"), ["苏州"]);
  assert.deepEqual(cities("昆山市"), ["苏州"]);
  assert.deepEqual(cities("义乌"), ["金华"]);
  assert.deepEqual(cities("海淀区"), ["北京"]);
});

test("English and pinyin city names", () => {
  for (const [location, expected] of [
    ["Shanghai, China", ["上海"]],
    ["Beijing", ["北京"]],
    ["Shenzhen, Guangdong, China", ["深圳"]],
    ["guangzhou", ["广州"]],
    ["Hangzhou", ["杭州"]],
    ["Chengdu, China", ["成都"]],
    ["Xi'an", ["西安"]],
    ["Suzhou", ["苏州"]],
    ["Pudong, Shanghai", ["上海"]],
  ])
    assert.deepEqual(cities(location), expected, location);
  assert.deepEqual(cities("Taizhou"), [], "two cities share the spelling");
});

test("nationwide and remote text is anywhere", () => {
  for (const location of ["全国", "远程", "不限", "多地", "异地", "Remote"])
    assert.deepEqual(chinaCitiesIn(location), { cities: [], anywhere: true }, location);
  assert.deepEqual(chinaCitiesIn("远程/上海"), { cities: ["上海"], anywhere: true });
  assert.deepEqual(chinaCitiesIn("全国-上海"), { cities: ["上海"], anywhere: true });
});

test("a district name two cities share is not guessed unless the city comes first", () => {
  assert.deepEqual(cities("鼓楼区"), []);
  assert.deepEqual(cities("朝阳区"), []);
  assert.deepEqual(cities("南京 鼓楼区"), ["南京"]);
  assert.deepEqual(cities("北京 朝阳区"), ["北京"]);
  assert.deepEqual(cities("朝阳"), [], "the city 朝阳 or Beijing's and Changchun's district");
  assert.deepEqual(cities("朝阳市"), ["朝阳"]);
  assert.deepEqual(cities("辽宁朝阳"), ["朝阳"]);
  assert.deepEqual(cities("吉林"), [], "the province, not 吉林市");
  assert.deepEqual(cities("吉林长春"), ["长春"]);
});

test("unrecognised text yields nothing", () => {
  for (const location of ["", null, undefined, "Singapore", "某某科技园", "张江"])
    assert.deepEqual(chinaCitiesIn(location), { cities: [], anywhere: false });
});

test("cityFits keeps chosen, unknown, nationwide and non-mainland jobs", () => {
  const job = (location, market = "CN") => ({ location, market });
  const shanghai = ["上海"];
  assert.equal(cityFits(job("北京 海淀区"), shanghai), false);
  assert.equal(cityFits(job("上海 浦东 张江"), shanghai), true);
  assert.equal(cityFits(job("北京/上海"), shanghai), true);
  assert.equal(cityFits(job("全国"), shanghai), true);
  assert.equal(cityFits(job("远程"), shanghai), true);
  assert.equal(cityFits(job("某某科技园"), shanghai), true);
  assert.equal(cityFits(job(""), shanghai), true);
  assert.equal(cityFits(job("Beijing", "SG"), shanghai), true);
  assert.equal(cityFits(job("北京", "HK"), shanghai), true);
  assert.equal(cityFits(job("北京"), []), true);
  assert.equal(cityFits(job("北京"), undefined), true);
  assert.equal(cityFits(job("昆山"), ["苏州"]), true);
  assert.equal(cityFits(job("义乌"), ["金华", "杭州"]), true);
  assert.equal(cityFits(job("义乌"), ["杭州"]), false);
  assert.equal(cityFits(job("苏州"), ["苏州市"]), true, "a full chosen name still matches");
});

test("the picker list has every mainland prefecture-level city once", () => {
  const names = CHINA_CITIES.map((city) => city.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.length > 330);
  for (const name of ["北京", "上海", "天津", "重庆", "苏州", "金华", "延边", "大兴安岭"])
    assert.ok(names.includes(name), name);
  for (const name of ["香港", "澳门", "台北", "浦东新区", "昆山"])
    assert.ok(!names.includes(name), name);
  assert.deepEqual(
    CHINA_CITIES.find((city) => city.name === "苏州"),
    { name: "苏州", province: "江苏", pinyin: "su zhou" },
  );
  for (const city of CHINA_CITIES)
    assert.deepEqual(cities(city.name), city.name === "朝阳" ? [] : [city.name], city.name);
});

test("every city in a list of cities is read, whatever joins them", () => {
  for (const location of [
    "北京 上海",
    "北京+上海",
    "北京&上海",
    "北京和上海",
    "北京及上海",
    "北京或上海",
    "北京·上海",
    "北京-上海",
    "Beijing & Shanghai",
    "Beijing and Shanghai",
  ]) {
    assert.deepEqual(
      chinaCitiesIn(location),
      { cities: ["北京", "上海"], anywhere: false },
      location,
    );
    assert.equal(cityFits({ market: "CN", location }, ["上海"]), true, location);
  }
  assert.deepEqual(cities("上海和昆山"), ["上海", "苏州"]);
  assert.deepEqual(cities("和田"), ["和田"], "和 inside a name is not a joiner");
});

test("'X等N城' and 'X等地' mean more places than named", () => {
  for (const location of ["北京等3城", "北京等三地", "北京等", "上海等地", "深圳等多个城市"]) {
    assert.equal(chinaCitiesIn(location).anywhere, true, location);
    assert.equal(cityFits({ market: "CN", location }, ["成都"]), true, location);
  }
  assert.deepEqual(cities("北京等3城"), ["北京"]);
});

test("a district after its city stays in that city; a city after it is another city", () => {
  for (const [location, expected] of [
    ["北京 朝阳", ["北京"]],
    ["北京·朝阳", ["北京"]],
    ["北京 海淀区 清河", ["北京"]],
    ["上海 浦东 张江", ["上海"]],
    ["北京市朝阳区", ["北京"]],
    ["长春 朝阳区", ["长春"]],
    ["苏州·昆山", ["苏州"]],
    ["广东深圳南山", ["深圳"]],
    ["北京 西安", ["北京", "西安"]],
  ])
    assert.deepEqual(cities(location), expected, location);
});

test("a district name that is also a city's name is not guessed alone", () => {
  assert.deepEqual(cities("朝阳·望京"), []);
  assert.equal(cityFits({ market: "CN", location: "朝阳·望京" }, ["北京"]), true);
  assert.deepEqual(cities("宝山"), [], "Shanghai's and Shuangyashan's 宝山区");
  assert.deepEqual(cities("富阳"), ["杭州"], "only Hangzhou has a 富阳");
  // A big city keeps its name over a small city's district of the same name.
  for (const name of ["西安", "中山", "大同"]) assert.deepEqual(cities(name), [name], name);
});

test("Chongqing's 江北区 and 渝北区 are in the table", () => {
  assert.deepEqual(cities("渝北区"), ["重庆"]);
  assert.deepEqual(cities("渝北"), ["重庆"]);
  assert.deepEqual(cities("重庆 江北区"), ["重庆"]);
  assert.deepEqual(cities("宁波 江北区"), ["宁波"]);
  assert.deepEqual(cities("江北区·观音桥"), [], "宁波 and 重庆 both have a 江北区");
  assert.equal(cityFits({ market: "CN", location: "江北区·观音桥" }, ["重庆"]), true);
});

test("English districts belong to the city named beside them", () => {
  for (const [location, expected] of [
    ["Chaoyang, Beijing, China", ["北京"]],
    ["Chaoyang District, Beijing", ["北京"]],
    ["Baoshan District, Shanghai", ["上海"]],
    ["Baoshan District, Shanghai, China", ["上海"]],
    ["Fuyang District, Hangzhou", ["杭州"]],
    ["Qingyang District, Chengdu", ["成都"]],
    ["Zhongshan District, Dalian", ["大连"]],
    ["Haidian District", ["北京"]],
    ["Chaoyang", []],
    ["Baoshan", []],
    ["Jinan", ["济南"]],
    ["Wuxi", ["无锡"]],
  ])
    assert.deepEqual(cities(location), expected, location);
});

test("a named province picks between cities that share an English name", () => {
  for (const [location, expected] of [
    ["Suzhou, Anhui, China", ["宿州"]],
    ["Suzhou, Jiangsu, China", ["苏州"]],
    ["Fuzhou, Jiangxi, China", ["抚州"]],
    ["Fuzhou, Fujian", ["福州"]],
    ["Taizhou, Zhejiang, China", ["台州"]],
    ["Taizhou, Jiangsu", ["泰州"]],
    ["Yulin, Shaanxi", ["榆林"]],
    ["Chaoyang, Liaoning", ["朝阳"]],
  ])
    assert.deepEqual(cities(location), expected, location);
  assert.equal(cityFits({ market: "CN", location: "Suzhou, Anhui, China" }, ["宿州"]), true);
});

test("province names stay provinces; 吉林市 and 海南藏族自治州 keep their cities", () => {
  for (const [location, expected] of [
    ["吉林", []],
    ["吉林市", ["吉林市"]],
    ["吉林省吉林市", ["吉林市"]],
    ["吉林长春", ["长春"]],
    ["Jilin", []],
    ["Jilin City", ["吉林市"]],
    ["Changchun, Jilin", ["长春"]],
    ["海南", []],
    ["海南 海口", ["海口"]],
    ["Haikou, Hainan", ["海口"]],
    ["海南藏族自治州", ["海南藏族自治州"]],
  ])
    assert.deepEqual(cities(location), expected, location);
  assert.equal(cityFits({ market: "CN", location: "吉林市" }, ["吉林市"]), true);
});

test("a city name run into a landmark word is the landmark, not the city", () => {
  for (const text of ["中山公园", "东方明珠", "中山路"])
    assert.deepEqual(chinaCitiesIn(text).cities, [], text);
  assert.deepEqual(chinaCitiesIn("上海 中山公园").cities, ["上海"]);
  assert.equal(cityFits({ market: "CN", location: "中山公园" }, ["上海"]), true);
});
