// 城市 and 最低月薪 on the 方向 page. Both are saved as soon as they change, like the Singapore
// status, because they decide which jobs the list folds away.
import { CHINA_CITIES } from "./china-cities.js";

// Highest minimum a person can set, per market in its own currency; the server checks the same.
export const MONTHLY_PAY_LIMIT = { CN: 500000, SG: 100000, HK: 500000 };
const SHOWN = 8;

const squash = (text) =>
  String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s']/gu, "")
    .replace(/市$/u, "");
const INDEX = CHINA_CITIES.map((city, order) => ({
  ...city,
  order,
  spelled: squash(city.pinyin),
  initials: city.pinyin
    .split(/\s+/u)
    .map((part) => part[0] ?? "")
    .join(""),
}));

// Name first, then full pinyin, then initials ("sz"), then province, so a typed name wins.
export function searchCities(query, chosen = []) {
  const text = squash(query);
  if (!text) return [];
  const taken = new Set(chosen);
  const score = (city) =>
    city.name === text
      ? 0
      : city.name.startsWith(text)
        ? 1
        : city.name.includes(text)
          ? 2
          : city.spelled.startsWith(text)
            ? 3
            : city.initials.startsWith(text)
              ? 4
              : city.province.startsWith(text)
                ? 5
                : -1;
  return INDEX.map((city) => ({ city, score: score(city) }))
    .filter(({ city, score }) => score >= 0 && !taken.has(city.name))
    .sort((a, b) => a.score - b.score || a.city.order - b.city.order)
    .slice(0, SHOWN)
    .map(({ city }) => ({ name: city.name, province: city.province }));
}

// The amount a typed minimum saves as: null clears it, undefined means it cannot be saved.
export function typedMonthlyPay(raw, market, badInput = false) {
  const text = String(raw ?? "").trim();
  if (badInput) return undefined;
  if (!text) return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 1 && value <= MONTHLY_PAY_LIMIT[market]
    ? Math.round(value)
    : undefined;
}

// A change whose value is worked out from the latest saved preferences when the save runs, not
// when the person clicks: the save spreads it ({ ...saved, ...change }) inside the preference
// write queue, or calls it with the saved preferences. Two quick clicks then never undo each
// other.
export function laterChange(field, compute, preferences) {
  const change = (saved) => ({ [field]: compute(saved ?? preferences()) });
  Object.defineProperty(change, field, { enumerable: true, get: () => compute(preferences()) });
  return change;
}

export const withCity = (name) => (saved) => {
  const cities = saved.chinaCities ?? [];
  return cities.includes(name) ? cities : [...cities, name];
};
export const withoutCity = (name) => (saved) =>
  (saved.chinaCities ?? []).filter((city) => city !== name);
export const withPay = (market, amount) => (saved) => {
  const next = { ...saved.minMonthlyPay };
  if (amount === null) delete next[market];
  else next[market] = amount;
  return next;
};

export function createPlacePaySettings({ h, icon, byId, preferences, markets, save }) {
  const search = byId("city-search");
  const options = byId("city-options");
  const chips = byId("city-chips");
  const payState = byId("pay-state");
  const payInputs = () => [...byId("pay-group").querySelectorAll("input[data-pay-market]")];
  const chosen = () => preferences().chinaCities ?? [];

  async function add(name) {
    search.value = "";
    options.hidden = true;
    await save(laterChange("chinaCities", withCity(name), preferences));
    search.focus();
  }

  function showOptions() {
    const found = searchCities(search.value, chosen());
    options.replaceChildren(
      ...found.map((city) =>
        h(
          "button",
          { type: "button", role: "option", class: "city-option", onclick: () => add(city.name) },
          city.name,
          city.province === city.name ? null : h("small", { text: city.province }),
        ),
      ),
    );
    if (!found.length && search.value.trim())
      options.append(h("span", { class: "city-none", text: "没有找到这个城市" }));
    options.hidden = !search.value.trim();
  }

  async function savePay(input) {
    const market = input.dataset.payMarket;
    const saved = preferences().minMonthlyPay ?? {};
    const amount = typedMonthlyPay(input.value, market, input.validity?.badInput);
    if (amount === undefined) {
      payState.textContent = `请填 1 到 ${MONTHLY_PAY_LIMIT[market].toLocaleString("zh-CN")} 之间的数字，或留空。`;
      payState.classList.add("warn");
      input.value = saved[market] ?? "";
      return;
    }
    payState.textContent = "";
    payState.classList.remove("warn");
    if ((saved[market] ?? null) === amount) return;
    await save(laterChange("minMonthlyPay", withPay(market, amount), preferences));
  }

  search.addEventListener("input", showOptions);
  search.addEventListener("focus", showOptions);
  // Enter inside the form would otherwise generate search routes.
  search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const first = searchCities(search.value, chosen())[0];
      if (first) add(first.name);
    } else if (event.key === "Escape") options.hidden = true;
  });
  search.addEventListener("blur", () => {
    // A click on an option lands after the blur.
    setTimeout(() => {
      if (search.ownerDocument?.activeElement?.closest?.("#city-options")) return;
      options.hidden = true;
    }, 150);
  });
  for (const input of payInputs()) {
    input.addEventListener("change", (event) => {
      // The form's own change handler would redraw the field from the saved value first.
      event.stopPropagation();
      savePay(input);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      savePay(input);
    });
  }

  function render() {
    const picked = markets();
    const saved = preferences();
    byId("city-group").hidden = !picked.includes("CN");
    const cities = saved.chinaCities ?? [];
    chips.replaceChildren(
      ...(cities.length
        ? cities.map((name) =>
            h(
              "span",
              { class: "city-chip" },
              name,
              h(
                "button",
                {
                  type: "button",
                  class: "city-chip-remove",
                  "aria-label": `移除${name}`,
                  onclick: (event) => {
                    event?.currentTarget?.closest?.(".city-chip")?.setAttribute("hidden", "");
                    return save(laterChange("chinaCities", withoutCity(name), preferences));
                  },
                },
                icon("x", "i sm"),
              ),
            ),
          )
        : [h("span", { class: "city-all", text: "不限城市" })]),
    );
    byId("pay-group").hidden = !picked.length;
    for (const input of payInputs()) {
      const market = input.dataset.payMarket;
      input.closest("label").hidden = !picked.includes(market);
      if (input.ownerDocument?.activeElement !== input)
        input.value = saved.minMonthlyPay?.[market] ?? "";
    }
  }

  return { render };
}
