import { commonQuestion } from "./common-questions.js";
import { companyKey } from "../domain/shortlist.js";
import { thirdPartySection } from "./field.js";

export const QUESTION_KINDS = Object.freeze([
  "fact",
  "preference",
  "open",
  "ask",
  "declaration",
  "consent",
  "voluntary",
]);
export const USER_ONLY_KINDS = ["declaration", "consent", "voluntary"];
// These signals control presentation and explicit promotion, never default reuse.
export function safetyText(value) {
  const traditional =
    "聲確簽別狀況殘隱權條產處僱辭訟實資屬違紀開銷撤罰協議業證懷傳黨願讀個護調儲備庫諾虛誠認許緊聯絡長監親推薦職員單貴們歷與國齡歲滿於錄盡負責無醫療藥為學預畢時當現經繫離請擔獲檢測師";
  const simplified =
    "声确签别状况残隐权条产处雇辞讼实资属违纪开销撤罚协议业证怀传党愿读个护调储备库诺虚诚认许紧联络长监亲推荐职员单贵们历与国龄岁满于录尽负责无医疗药为学预毕时当现经系离请担获检测师";
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/./gu, (c) => {
      const i = traditional.indexOf(c);
      return i < 0 ? c : simplified[i];
    });
}
export const isSalary = (text) =>
  /\b(?:salary|compensation|pay|remuneration|package|ctc)\b|薪资|薪水|工资|待遇|月薪|年薪/iu.test(
    safetyText(text),
  );
export const regionalQuestion = (text, commonId) =>
  ["work_pass", "needs_sponsorship", "work_authorized", "residency", "nationality"].includes(
    commonId,
  ) ||
  /\b(?:visa|sponsor\w*|work (?:permit|pass|rights?|authorization)|citizen\w*|permanent resident|employment pass|s pass|pr|hkid|immigration|local hire)\b|(?:eligible|entitled|right|authori[sz]ed|permitted) to (?:live and )?work|legal(?:ly)?.*work|\bare you a local\b|工作准证|担保|工作资格|工作权利|公民|永久居民|签证|合法.*工作|工作许可|居留|户籍|户口|身份证/iu.test(
    safetyText(text),
  );

export function ageRule(text) {
  text = safetyText(text).trim();
  const minimum = text.match(
    /^(?:(?:are you\s+(?:aged?\s+)?)?at least|(?:is your )?age\s*>=)\s*(\d{1,3})(?:\s*years?(?: old)?)?[?.\s]*$|^(?:are you\s+)?(\d{1,3})(?:\s+years?)?\s+or older[?.\s]*$|^(?:您|你)?(?:是否)?(?:已)?年满\s*(\d{1,3})\s*(?:周岁|岁)[？?。\s]*$/iu,
  );
  if (minimum) return { age: Number(minimum[1] ?? minimum[2] ?? minimum[3]), operator: "gte" };
  const other = text.match(
    /^(?:are you\s+)(under|below|over|older than|younger than)\s*(\d{1,3})(?:\s*years?(?: old)?)?[?.\s]*$|^(?:您|你)?(?:是否)?未满\s*(\d{1,3})\s*(?:周岁|岁)[？?。\s]*$|^(\d{1,3})\s*(?:周岁|岁)(以下|以上)[？?。\s]*$/iu,
  );
  if (!other) return null;
  return {
    age: Number(other[2] ?? other[3] ?? other[4]),
    operator: other[1] && /over|older/iu.test(other[1]) ? "gt" : other[5] === "以上" ? "gte" : "lt",
  };
}
export const ageThreshold = (text) => {
  const rule = ageRule(text);
  return rule?.operator === "gte" ? rule.age : null;
};

export function companyQuestion(text, org) {
  text = safetyText(text);
  const company = companyKey(org ?? "");
  return (
    /\b(?:this|our) (?:company|hospital|bank|firm|group|hotels?|clinics?|school)\b|where did you find this job|which ward would you like/iu.test(
      text,
    ) ||
    /\b(?:worked|working|employed|interned)\b.*\b(?:here|for us|with us|by us|our|this)\b|previously (?:been )?employed by|(?:relatives?|family|friends?|related to).*(?:employ|work|company)|know anyone|(?:applied|applying).*(?:before|previously|with us|this company)|previously applied|\breferr(?:al|ed|er)\b|refer you|how did you hear|source of application|current or former (?:employee|staff)|internal (?:applicant|candidate)|existing (?:staff|employee)|employee id|interviewed by us|first application|our (?:firm|hotels?|clinics?|hospital|school|bank|group|subsidiaries|programme|company|values)|(?:of|by|with|to) the (?:company|bank|hospital|group|firm|ministry)|position applied for|job requisition|本公司|我司|亲戚|亲属|如何得知|招聘信息来源|从何得知|本单位|本行|本院|本集团|本校|本系统|贵公司|贵司|贵单位|我行|我院|我校|我们的|家属|配偶|内推|推荐|在职员工|申请职位|应聘职位|职位编号/iu.test(
      text,
    ) ||
    Boolean(company && company.length > 1 && companyKey(text).includes(company))
  );
}

export function classifyQuestion(field, { confirmed = false, kindGuess } = {}) {
  if (typeof field === "string") field = { question: field };
  const explicit = String(field.sectionType ?? "").toLowerCase();
  if (USER_ONLY_KINDS.includes(explicit)) return explicit;
  const guess = String(kindGuess ?? field.kind_guess ?? "").toLowerCase();
  if (USER_ONLY_KINDS.includes(guess)) return guess;
  const label = safetyText(field.question);
  const section = safetyText(`${field.context ?? ""} ${field.sectionType ?? ""}`).replace(
    /_/gu,
    " ",
  );
  const text = `${label} ${safetyText(field.hint)} ${section}`;
  if (
    /^today['’]s date[?.\s]*$/iu.test(label) ||
    /\bi (?:hereby )?(?:certify|declare|confirm|acknowledge|attest|affirm|verify)\b|\bi understand and agree\b|undersigned|to the best of my knowledge|true and (?:complete|correct|accurate)|\bdeclarations?\b|\b(?:e[ -]?)?signature\b|sign here|undertaking|attestation|本人(?:确认|声明|承诺|保证|知悉)|申请人声明|我承诺|诚信承诺|(?:以上|上述|所填|提供).*(?:属实|真实|准确)|签名|签署/iu.test(
      text,
    ) ||
    /声明|acknowledg(?:e)?ment|certification|signing|sign.off|确认书|承诺/iu.test(section)
  )
    return "declaration";
  if (
    /self[ -]?identification|\bEEO\b|EEOC|equal (?:employment )?opportunity|diversity|voluntary|demographic|equality|inclusion|自愿|平等就业|多元/iu.test(
      section,
    )
  )
    return "voluntary";
  if (
    field.type === "consent" ||
    /privacy|consent|terms|agreement|authori[sz]ation|data protection|PDPA|PDPO|PICS|GDPR|personal information collection|talent network|隐私|私隐|同意|授权|免责|人才库/iu.test(
      section,
    )
  )
    return "consent";
  const professional =
    /experience (?:in|with)|years of experience|training|knowledge|skills?|familiar with|school attended|registered .*practitioner|cuisine .*cook|熟悉|经验|培训|知识/iu.test(
      label,
    ) &&
    !/\bi (?:agree|confirm|accept|understand|acknowledge|declare|certify|authori[sz]e)|本人|我同意|我确认/iu.test(
      text,
    );
  if (/\bEEO\b|self[ -]?identification|equal (?:employment )?opportunity/iu.test(label))
    return "voluntary";
  const subject = professional
    ? `${label.split(/[;；]/u).slice(1).join(" ")} ${safetyText(field.hint)} ${section}`
    : text;
  if (
    /\b(?:gender|sex|pronouns?|race|ethnicity|ethnic|veterans?|disabilit(?:y|ies)|religio\w*|sexual orientation|sexuality|marital status|nationality of origin|hispanic|latino|transgender|LGBTQ\w*|aboriginal|torres strait islander|indigenous)\b|性别|族裔|民族|残障|残疾|退伍|性取向|宗教|人称代词|婚姻状况|婚育|政治面貌/iu.test(
      subject,
    )
  )
    return "voluntary";
  if (
    /\b(?:convict\w*|found guilty|charged|courts?|criminal|offen[cs]es?|bankrupt\w*|insolven\w*|investigat\w*|disciplinary|dismiss\w*|terminat\w*|asked to resign|suspend\w*|revok\w*|non[ -]compete|restrictive covenants?|sanction\w*|debarr?\w*|conflicts? of interest|politically exposed|arrest\w*|police record|regulat\w*|practising certificate|barred|judg(?:e)?ment debts?|caution\w*|deport\w*)\b|犯罪|刑事|利益冲突|破产|制裁|处分|解雇|辞职|诉讼|法律纠纷|定罪|判刑|判罪|开除|辞退|吊销|撤销|违法|违纪|被捕|失信|竞业|保密协议|行政处罚/iu.test(
      subject,
    ) ||
    /\blegal\b|disclosure/iu.test(section)
  )
    return "declaration";
  if (
    /\b(?:health conditions?|medical|injur\w*|illness\w*|pregnan\w*|medication\w*|impairment\w*)\b|健康状况|疾病|病史|怀孕|传染病/iu.test(
      subject,
    )
  )
    return "voluntary";
  if (
    /\bi (?:have read and |understand and )?(?:agree|accept)|\bconsent\b|\bauthori[sz]e (?:us|the|.* to (?:contact|conduct|process))|background checks?|reference checks?|contact (?:my referees|your current employer)|credit check|drug test|personal data|PDPA|PDPO|PICS|personal information collection|collect,? use and disclose|read and understood|by (?:ticking|checking|submitting)|share my profile|data processing|privacy (?:polic\w*|notices?)|terms|talent (?:pool|community)|marketing|newsletters?|keep my (?:information|cv)|opt-(?:in|out)|隐私|私隐|人才.*库|同意|授权|条款|招聘资讯推送|营销短信|已阅读|我接受|背景调查/iu.test(
      subject,
    )
  )
    return "consent";
  // Permission to record, transcribe or film the person (interviews, calls, video): their own
  // consent however the site words it ("Can Metaview transcribe all your interviews?").
  if (
    /\b(?:record\w*|transcri\w*|film\w*|video[- ]?tap\w*|note[- ]?tak\w*)\b[^.?!]{0,80}\b(?:interviews?|calls?|conversations?|meetings?|sessions?|you|your)\b|\b(?:interviews?|calls?|conversations?|meetings?)\b[^.?!]{0,60}\b(?:record\w*|transcri\w*)\b|录音|录像|录制|转录/iu.test(
      text,
    )
  )
    return "consent";
  if (ageRule(label)) return "fact";
  // A plain "Age" / 年龄 asks a fact about the person, like a date of birth; it is not a
  // declaration (an EEO section's age question is voluntary above, by its section).
  if (/\bage\b|how old|years old|年龄|岁数|周岁|岁以下/iu.test(label)) return "fact";
  if (
    /\b(?:why|describe|tell us|cover letter|motivation|what interests you|attract\w*|excite\w*|interest in|fit for|reason for applying|preferred department)\b|为什么|为何|描述|谈谈|求职信|加入.*原因|动机|理由|理解|了解|带来|意向|志愿/iu.test(
      label,
    ) ||
    field.type === "textarea"
  )
    return "open";
  return commonQuestion(label, field)?.common.kind ?? (confirmed ? "fact" : "ask");
}

export function canPromote(field, context = {}) {
  return (
    !USER_ONLY_KINDS.includes(classifyQuestion(field, context)) &&
    !thirdPartySection(field) &&
    !(field.selfOccurrence > 0) &&
    !companyQuestion(`${field.question} ${field.context ?? ""}`, context.org) &&
    !ageRule(field.question) &&
    classifyQuestion(field) !== "open" &&
    !/^(?:yes|no|accept|agree|confirm|是|否|接受|确认)$/iu.test(field.question.trim())
  );
}

// Sensitive wordings the person answers themselves every time: links to people at the
// company, conflicts of interest, criminal record, discipline, bankruptcy, dismissal, public
// office. English and Chinese.
const SENSITIVE = [
  /\b(relatives?|related to|family(?: members?)?|spouse|immediate family|household)\b[^.?]*\b(employ|work|staff|director|officer|board)/iu,
  /\bconflicts? of interest\b/iu,
  /\b(criminal|convicted|conviction|offen[cs]es?|arrested|charged with)\b/iu,
  /\b(disciplinary|misconduct)\b/iu,
  /\bbankrupt/iu,
  /\b(dismissed|terminated|fired|asked to resign)\b/iu,
  /\b(government|public) (official|office|servant)s?\b|\bpolitically exposed\b/iu,
  /亲属|亲戚|家属|配偶|利益冲突|犯罪|刑事|定罪|判刑|违法记录|纪律处分|处分|破产|解雇|开除|辞退|政府官员|公职人员/u,
];
export const sensitiveQuestion = (text) =>
  SENSITIVE.some((rx) => rx.test(safetyText(String(text ?? ""))));

// A question about this one job (which position, the job's code, how the person heard of it):
// its answer belongs to this application, never to the library.
export function perJobQuestion(text) {
  const label = safetyText(text);
  if (/\b(?:current|present|previous|last|most recent)\b|目前|现任|上一份/iu.test(label))
    return false;
  return /\b(?:position|role|job title|vacancy|job (?:id|code|ref\w*|number)|requisition|posting|applying for|apply(?:ing)? to|how did you (?:hear|find|learn))\b|职位|岗位|应聘|招聘信息来源|如何得知/iu.test(
    label,
  );
}

// Where an answer the person gives is kept (decision 2), said the same way in the list and
// done the same way by the runner:
//   library: the answer library, offered (yellow) the next time the question is asked
//   application: this application only (a company, job or open question)
//   sensitive: kept, but asked again (red) every time
//   never: declarations and consents, decided in each application
export function saveKind(field, org = null) {
  const question = String(field?.question ?? "");
  const kind = classifyQuestion(field ?? { question });
  if (sensitiveQuestion(question) || kind === "voluntary") return "sensitive";
  if (kind === "declaration" || kind === "consent") return "never";
  if (
    kind === "open" ||
    perJobQuestion(question) ||
    thirdPartySection(field ?? {}) ||
    companyQuestion(`${question} ${field?.context ?? ""}`, org)
  )
    return "application";
  return "library";
}
