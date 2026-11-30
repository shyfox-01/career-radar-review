export function prepare(cardsJson) {
  const cards = JSON.parse(cardsJson);
  const candidates = [];
  const fixed = [];
  for (const { id, title, company, description, card_only, minimum_years } of cards) {
    const senior =
      /\b(senior|sr|manager|head|director|principal|avp|vp|chief|lead)\b(?!\s+generation)/iu;
    const early = /\b(intern|internship|trainee|graduate|student)\b/iu;
    if (senior.test(title) && !early.test(title.replace(/graduate recruitment/giu, ""))) {
      fixed.push({ id, status: "drop", reason: "规则：标题是高级岗位" });
    } else if (Number.isFinite(minimum_years) && minimum_years >= 3) {
      fixed.push({ id, status: "drop", reason: "规则：该职位明确要求至少 3 年经验" });
    } else if (!description.trim() && !card_only) {
      fixed.push({ id, status: "pending", reason: "职位资料不足" });
    } else {
      candidates.push({ id, title, company, description });
    }
  }
  return { candidates_json: JSON.stringify(candidates), fixed_json: JSON.stringify(fixed) };
}

export function finalize(candidatesJson, fixedJson, modelResult) {
  const candidates = JSON.parse(candidatesJson);
  const fixed = JSON.parse(fixedJson);
  let decisions = [];
  try {
    const parsed = typeof modelResult === "string" ? JSON.parse(modelResult) : modelResult;
    const allowed = new Set(candidates.map(({ id }) => id));
    const ids = new Set();
    if (!Array.isArray(parsed.decisions) || parsed.decisions.length !== allowed.size) {
      throw new Error("Incomplete model decisions");
    }
    for (const { id, status } of parsed.decisions) {
      if (!allowed.has(id) || ids.has(id) || !["keep", "drop", "pending"].includes(status)) {
        throw new Error("Invalid model decision");
      }
      ids.add(id);
      decisions.push({ id, status, reason: status === "pending" ? "待人工判断" : "模型筛选" });
    }
  } catch {
    decisions = candidates.map(({ id }) => ({
      id,
      status: "pending",
      reason: "模型失败或输出不完整",
    }));
  }
  return { decisions_json: JSON.stringify([...fixed, ...decisions]) };
}

export function simulate(candidatesJson, scenario) {
  if (scenario === "failure") return { text: "" };
  const decisions = JSON.parse(candidatesJson).map(({ id, description }) => ({
    id,
    status: /SQL|Python|Tableau/iu.test(description) ? "keep" : "drop",
  }));
  return { text: JSON.stringify({ decisions }) };
}
