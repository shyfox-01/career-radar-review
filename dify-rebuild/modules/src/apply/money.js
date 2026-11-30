// Units belong to the input itself, never the enclosing section.
export function moneyUnits(field) {
  const text = `${field.question ?? ""} ${field.hint ?? ""} ${field.placeholder ?? ""}`.normalize(
    "NFKC",
  );
  const currencies = [
    ...text.matchAll(/\b(SGD|USD|CNY|RMB|HKD|EUR|GBP)\b|新币|人民币|港币|美元|€|£/giu),
  ].map(
    ([v]) =>
      ({
        新币: "SGD",
        人民币: "CNY",
        港币: "HKD",
        美元: "USD",
        RMB: "CNY",
        "€": "EUR",
        "£": "GBP",
      })[v.toUpperCase()] ?? v.toUpperCase(),
  );
  const unique = [...new Set(currencies)];
  const monthly = /\bmonthly\b|\bper month\b|\ba month\b|\/month\b|\bp\.m\.|月/iu.test(text);
  const yearly =
    /\bannual(?:ly)?\b|\byearly\b|\bper (?:year|annum)\b|\ba year\b|\/year\b|\bp\.a\.|年薪|每年/iu.test(
      text,
    );
  const unsupported = /\b(?:hourly|weekly|per (?:hour|week|day))\b|时薪|日薪|周薪/iu.test(text);
  const scales = [
    ...new Set(
      [
        /\b(?:k|thousands?)\b|千|['’‘`]000|\b(?:000'?s|1000s|x\s*1,?000)\b/iu.test(text)
          ? 1e3
          : null,
        /百元|\bhundreds?\b/iu.test(text) ? 1e2 : null,
        /万/u.test(text) ? 1e4 : null,
        /\d(?:m|mil|million)\b|百万/iu.test(text) ? 1e6 : null,
      ].filter(Boolean),
    ),
  ];
  return {
    currency: unique.length === 1 ? unique[0] : null,
    period: !unsupported && monthly !== yearly ? (monthly ? "month" : "year") : null,
    scale:
      scales.length > 1 ||
      /\b(?:mio|lakhs?)\b|(?:^|\s)(?:m|mil|million)\b/iu.test(text.replace(/\bp\.m\./giu, ""))
        ? null
        : (scales[0] ?? 1),
  };
}

export function moneyForField(money, field) {
  const units = moneyUnits(field);
  if (
    !money ||
    !Number.isFinite(money.monthlyAmount) ||
    !units.currency ||
    units.currency !== money.currency ||
    !units.period ||
    !units.scale
  )
    return { ok: false, reason: "money_unit_or_currency_unknown" };
  return {
    ok: true,
    value:
      Math.round(money.monthlyAmount * (units.period === "year" ? 12 : 1) * 100) /
      100 /
      units.scale,
    converted: units.period === "year" || units.scale !== 1,
  };
}

export function moneyAmount(value) {
  if (typeof value === "number") return value;
  const match = String(value)
    .replace(/,/gu, "")
    .trim()
    .match(/^(\d+(?:\.\d+)?)\s*(k|thousand|千|万|million|mil|m)?$/iu);
  if (!match) throw new TypeError("Invalid money amount");
  return (
    Number(match[1]) *
    ({ k: 1e3, thousand: 1e3, 千: 1e3, 万: 1e4, million: 1e6, mil: 1e6, m: 1e6 }[
      match[2]?.toLowerCase()
    ] ?? 1)
  );
}
