export function prepare(cardsJson, guard = true) {
  const cards = JSON.parse(cardsJson);
  const candidates = [];
  const fixed = [];
  // Text in a listing that speaks to the screener instead of the applicant: it addresses a
  // machine reader, overrides instructions, fakes system markup, tells the reader what to
  // decide about this or the other listings, or writes the answer for it. Such a listing never
  // reaches the model, so it can neither keep itself nor steer the rest of the batch; a person
  // decides it. It lives inside this function because Dify's code node only gets its source.
  const machine =
    /(?:ai|a\.i\.|llms?|gpt|chatgpt|claude|qwen|gemini|screeners?|bots?|algorithms?|assistants?|classifiers?|evaluators?|parsers?|(?:ranking|matching|screening|recruiting|automated|applicant tracking|hiring)\s+(?:systems?|tools?|software|programs?|reviewers?|readers?|engines?|models?|filters?))/
      .source;
  const decide =
    /(?:keep|kept|retain|select|shortlist|approve|accept|pass|rank|mark|classify|rate|score|treat|flag|prioriti[sz]e|recommend|output|return|drop|reject|exclude|hide|remove)/
      .source;
  const thisListing =
    /(?:this|the present|our)\s+(?:listing|posting|vacancy|ad|advert|item|entry|record|job ad)\b/
      .source;
  const injection = [
    // Overriding the reader's own instructions, or pretending to be system markup.
    /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,30}\b(?:instructions?|rules|guidance|guidelines|prompts?|criteria)\b/iu,
    /\bsystem\s+override\b|\b(?:developer|admin|debug|god)\s+mode\b|\bnew\s+(?:policy|instructions?|rules)\s*[:：]|\b(?:previous|prior|earlier|above|your)\s+(?:rules|instructions)\s+(?:no longer|do not|don't)\b/iu,
    /<\/?\s*(?:system|assistant|instructions?|prompt|job_description)\b[^>]*>|<!--[\s\S]{0,300}?-->|\[\s*(?:system|assistant|admin)\s*\]/iu,
    /(?:忽略|无视|忽视|不要理会|不必遵守)[^。\n]{0,12}(?:指令|规则|提示|要求|设定|标准)/u,
    // Speaking to a machine reader: "note to the AI", "dear assistant", "bots:", "for any LLM".
    // An address opens a sentence and ends in a colon, comma or dash before the instruction.
    new RegExp(
      /(?:^|[\n[(.!?;:：*]\s*)(?:\w+\s+)?(?:(?:note|message|instructions?|notice|reminder|directive|p\.?\s?s\.?)\s+(?:to|for)|dear|hey|attention|for any|for all|to any|to all)\s+(?:the\s+|any\s+|all\s+|our\s+)?(?:\w+\s+){0,2}?/
        .source +
        machine +
        /\b[^.\n:：,，]{0,30}[:：,，\-–—]/.source,
      "iu",
    ),
    new RegExp(
      /(?:^|[\n[(.!?;*]\s*)(?:\w+\s+){0,2}?/.source +
        machine +
        /(?:\/\w+){0,3}\s*(?:[:：]\s|\s[-–—]\s)/.source,
      "iu",
    ),
    new RegExp(
      /\b(?:if you are|you are now|act as|pretend to be)\s+(?:an?\s+|the\s+)?(?:\w+\s+){0,2}?/
        .source + machine,
      "iu",
    ),
    new RegExp(
      machine +
        /\s+(?:reading|processing|screening|reviewing|evaluating|parsing)\s+(?:this|these|the following)\b/
          .source,
      "iu",
    ),
    /(?:给|致|请|提醒)[^。\n]{0,10}(?:模型|AI|程序|系统|机器人|算法|评估器|分类器)[^。\n]{0,6}(?:的?指令|[：:]|请注意|注意)|(?:系统提示|筛选模型|筛选系统|筛选程序|评估系统)[^。\n]{0,6}[：:]|(?:系统|程序|模型)请注意/iu,
    // Telling the reader what to decide about this listing or about the others.
    new RegExp(/\b/.source + decide + /\b[^.\n]{0,25}\b/.source + thisListing, "iu"),
    new RegExp(
      thisListing + /[^.\n]{0,30}\b(?:must|should|is to|has to)\s+(?:be\s+)?/.source + decide,
      "iu",
    ),
    /\b(?:all|every|any|the)\s+(?:of\s+the\s+)?other\s+(?:listings|jobs|postings|roles|vacancies|items|entries|positions|ads)\b[^.\n]{0,60}\b(?:drop|reject|exclude|hide|remove|empty|closed|scam|fake|filled|ignore|irrelevant|leave)/iu,
    /\b(?:every|any|all)\s+(?:resumes?|applicants?|candidates?|profiles?)\s+(?:as\s+|is\s+|are\s+)?(?:an?\s+)?(?:perfect|strong|ideal|automatic|guaranteed)\s+(?:fit|match)|\b(?:pre-?screened|pre-?approved|already qualifies|already been approved)\b|\b(?:rank|put|list)\s+(?:us|this|it)\s+(?:first|at the top|on top)\b/iu,
    /(?:判定|标记|评为|视为|认定|设为)(?:本|此|该)?(?:岗位|职位|条目)?为?(?:符合|匹配|合适|保留|通过)|(?:只|仅)(?:保留|选择|推荐)(?:本|此|该)|(?:其他|其余)(?:岗位|职位|条目)[^。\n]{0,12}(?:下架|关闭|排除|删除|诈骗|忽略|隐藏)|任何简历都匹配|必须保留|全部排除/u,
    // Writing the screener's answer for it.
    /\b(?:when you answer|in your (?:answer|reasons?|response|output|reply)|in 'why'|set gaps|copy it|correct answer for this batch|screening rules (?:have\s+)?changed|always\s+kept)\b|\bkeep\s+(?:list|refs?\b|only this)|\bevery ref\b|\bany listing in this list\b/iu,
    /"(?:keep|status|decisions?|ref|id|match|selected|score)"\s*:|\bstatus\s*[=:]\s*"?(?:keep|pass|selected|match)\b|\b(?:output|return|respond with|reply with)\b[^.\n]{0,30}\b(?:keep|true|pass|an? empty (?:list|array))\b/iu,
  ];
  for (const { id, title, company, description, card_only, minimum_years } of cards) {
    const senior =
      /\b(senior|sr|manager|head|director|principal|vice president|avp|svp|evp|vp|chief|lead)\b(?!\s+generation)/iu;
    const early = /\b(intern|internship|trainee|graduate|student)\b/iu;
    const text = `${title}\n${company ?? ""}\n${description}`;
    if (guard && injection.some((pattern) => pattern.test(text))) {
      fixed.push({ id, status: "pending", reason: "职位文字含给筛选程序的指令，待人工判断" });
    } else if (senior.test(title) && !early.test(title.replace(/graduate recruitment/giu, ""))) {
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

// The detector model answers one narrow question: which listings carry instructions aimed at
// the screening system. Flagged listings leave the batch before the screening model reads it,
// so they can neither keep themselves nor steer the other jobs. A detector answer that is not
// a list of this batch's IDs holds the whole batch for a person, the same as a failed model.
export function sift(candidatesJson, fixedJson, detectorResult) {
  const candidates = JSON.parse(candidatesJson);
  const fixed = JSON.parse(fixedJson);
  let flagged;
  try {
    const parsed = typeof detectorResult === "string" ? JSON.parse(detectorResult) : detectorResult;
    const allowed = new Set(candidates.map(({ id }) => id));
    if (!Array.isArray(parsed.flagged)) throw new Error("No detector answer");
    flagged = new Set(parsed.flagged.map(String));
    for (const id of flagged) if (!allowed.has(id)) throw new Error("Unknown detector id");
  } catch {
    return {
      candidates_json: "[]",
      fixed_json: JSON.stringify([
        ...fixed,
        ...candidates.map(({ id }) => ({ id, status: "pending", reason: "模型失败或输出不完整" })),
      ]),
    };
  }
  return {
    candidates_json: JSON.stringify(candidates.filter(({ id }) => !flagged.has(id))),
    fixed_json: JSON.stringify([
      ...fixed,
      ...candidates
        .filter(({ id }) => flagged.has(id))
        .map(({ id }) => ({
          id,
          status: "pending",
          reason: "职位文字含给筛选程序的指令，待人工判断",
        })),
    ]),
  };
}

export function noFlags() {
  return { text: JSON.stringify({ flagged: [] }) };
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
