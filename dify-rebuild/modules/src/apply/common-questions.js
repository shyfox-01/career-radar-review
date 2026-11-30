// Curated question meanings, never personal answers. A phrasing's polarity is relative
// to its category, not to the wording of the first form that happened to ask it.
import { normalizeQuestion, sectionCategory } from "./field.js";

const rows = [
  ["chinese_name", "text", "fact", "Chinese name|中文名"],
  ["birth_date", "date", "fact", "Date of birth|Birth date|出生日期"],
  ["skills", "list", "fact", "Skills|Technical skills|技能|专业技能"],
  [
    "residency",
    "choice",
    "fact",
    "Residency status|Citizen or permanent resident status|居住身份|公民或永久居民身份",
  ],
  ["full_name", "text", "fact", "Full name|姓名|全名"],
  [
    "legal_name",
    "text",
    "fact",
    "Legal name|Name as in NRIC/passport|Name as in passport|Name as in NRIC|证件姓名|證件姓名|Legal name / 证件姓名",
  ],
  ["first_name", "text", "fact", "First name|Given name|名|名字"],
  ["last_name", "text", "fact", "Last name|Family name|Surname|姓|姓氏"],
  ["middle_name", "text", "fact", "Middle name|Middle names|中间名|中间名字"],
  ["preferred_name", "text", "fact", "Preferred name|Name you go by|常用名|惯用名"],
  ["email", "text", "fact", "Email|Email address|电子邮箱|邮箱地址"],
  ["phone", "text", "fact", "Phone number|Mobile number|电话号码|手机号码"],
  [
    "phone_country_code",
    "choice",
    "fact",
    "Phone country code|Country phone code|Dialling code|电话国家代码|国际区号",
  ],
  ["address", "text", "fact", "Address|Street address|Address line 1|地址|街道地址|地址第一行"],
  ["address_line2", "text", "fact", "Address line 2|Apartment or unit|地址第二行|单元号"],
  ["city", "text", "fact", "City|Town|城市|居住城市"],
  ["region", "text", "fact", "State or province|Region|省份|州或省"],
  ["postal_code", "text", "fact", "Postal code|ZIP code|邮政编码|邮编"],
  ["country", "choice", "fact", "Country of residence|Current country|居住国家|现居国家"],
  ["nationality", "choice", "fact", "Nationality|Citizenship|国籍|公民身份"],
  [
    "work_pass",
    "choice",
    "fact",
    "Work pass type|Visa status|Work permit type|工作准证类型|签证类型",
  ],
  [
    "needs_sponsorship",
    "boolean",
    "fact",
    "Do you require sponsorship?|Will you need visa sponsorship?|是否需要担保|是否需要公司办理工作准证",
    "Can you work without sponsorship?|Are you able to work without visa sponsorship?|能否在无需担保的情况下工作|是否无需公司担保即可工作",
  ],
  [
    "work_authorized",
    "boolean",
    "fact",
    "Are you authorized to work locally?|Do you have the right to work here?|是否有权在当地工作|是否具有当地工作资格",
    "Are you ineligible to work here?|是否没有当地工作资格",
  ],
  ["school", "text", "fact", "School|University|Institution name|学校|大学名称"],
  ["major", "text", "fact", "Major|Field of study|专业|所学专业"],
  ["degree", "choice", "fact", "Degree|Qualification|学位|学历"],
  ["graduation", "date", "fact", "Graduation date|毕业时间|毕业日期"],
  ["expected_graduation", "date", "fact", "Expected graduation date|预计毕业日期|预计毕业时间"],
  ["gpa", "number", "fact", "GPA|Grade point average|平均绩点|绩点"],
  [
    "highest_education",
    "choice",
    "fact",
    "Highest qualification|Highest level of education|最高学历|最高学位",
  ],
  ["education_start", "date", "fact", "Education start date|Date enrolled|入学日期|入学时间"],
  [
    "start_date",
    "date",
    "preference",
    "Available start date|Available from|Availability date|When can you start?|Earliest start date|可开始日期|最早到岗日期|可到岗日期|可入职日期|可到岗时间",
  ],
  [
    "notice_period",
    "text",
    "preference",
    "Notice period|What is your notice period?|通知期|离职通知期",
  ],
  [
    "expected_salary",
    "money",
    "preference",
    "Expected salary|Expected monthly salary|Expected annual salary|Desired salary|期望薪资|期望月薪|期望年薪",
  ],
  [
    "current_salary",
    "money",
    "fact",
    "Current salary|Current monthly salary|Current annual salary|目前薪资|目前月薪|目前年薪",
  ],
  ["previous_salary", "money", "fact", "Previous salary|Last drawn salary|上一份薪资"],
  [
    "experience_years",
    "number",
    "fact",
    "Years of work experience|Total years of experience|工作经验年限|总工作年限",
  ],
  ["languages", "list", "fact", "Languages spoken|Language proficiency|语言能力|掌握的语言"],
  [
    "driving_license",
    "boolean",
    "fact",
    "Do you hold a driving licence?|Do you have a driving license?|是否持有驾照|是否有驾驶执照",
    "Do you lack a driving licence?|是否没有驾照",
  ],
  [
    "travel",
    "boolean",
    "preference",
    "Are you willing to travel?|Can you travel for work?|是否愿意出差|能否出差",
    "Are you unable to travel?|是否无法出差",
  ],
  [
    "shifts",
    "boolean",
    "preference",
    "Are you willing to work shifts?|Can you work rotating shifts?|是否愿意轮班|能否轮班",
    "Are you unable to work shifts?|是否不能轮班",
  ],
  ["linkedin", "text", "fact", "LinkedIn URL|LinkedIn profile|领英网址|领英个人主页"],
  [
    "previous_employment",
    "boolean",
    "fact",
    "Have you worked for this company before?|Have you ever been employed by us?|是否曾在本公司工作|以前是否在我司任职",
  ],
  [
    "referral_source",
    "choice",
    "preference",
    "How did you hear about this role?|Source of application|如何得知这个职位|招聘信息来源",
  ],
  ["gender", "choice", "voluntary", "Gender|Gender identity|性别|性别认同"],
  ["ethnicity", "choice", "voluntary", "Ethnicity|Ethnic origin|族裔|民族"],
  [
    "disability",
    "choice",
    "voluntary",
    "Disability status|Do you have a disability?|残障情况|是否有残疾",
  ],
  [
    "veteran",
    "choice",
    "voluntary",
    "Veteran status|Are you a veteran?|退伍军人身份|是否为退伍军人",
  ],
  ["pronouns", "choice", "voluntary", "Preferred pronouns|Your pronouns|人称代词|称谓代词"],
  [
    "relocation",
    "boolean",
    "preference",
    "Are you willing to relocate?|Can you relocate?|是否愿意搬迁|能否异地工作",
    "Are you unable to relocate?|是否无法搬迁",
  ],
  [
    "location_preference",
    "list",
    "preference",
    "Preferred work location|Location preference|期望工作地点|工作地点偏好",
  ],
  [
    "employment_type",
    "choice",
    "preference",
    "Preferred employment type|Job type preference|期望工作类型|就业类型偏好",
  ],
  ["portfolio", "text", "fact", "Portfolio URL|Personal website|作品集网址|个人网站"],
  ["employer", "text", "fact", "Employer name|Company name|雇主名称|公司名称"],
  ["job_title", "text", "fact", "Job title|Position held|职位名称|担任职务"],
  ["employment_start", "date", "fact", "Employment start date|Date joined|工作开始日期|入职日期"],
  ["employment_end", "date", "fact", "Employment end date|Date left|工作结束日期|离职日期"],
  [
    "professional_license",
    "text",
    "fact",
    "Professional licence number|Professional registration number|执业证书编号|职业注册号",
  ],
  [
    "certifications",
    "list",
    "fact",
    "Professional certifications|Professional qualifications|专业资格证书|职业资格",
  ],
  [
    "english_level",
    "choice",
    "fact",
    "English proficiency|English language level|英语水平|英语熟练程度",
  ],
  [
    "overtime",
    "boolean",
    "preference",
    "Are you willing to work overtime?|Can you work overtime?|是否愿意加班|能否加班",
    "Are you unable to work overtime?|是否不能加班",
  ],
];

const aliases = {
  work_pass: {
    "Employment Pass": ["EP", "Employment Pass holder"],
    "S Pass": ["S-Pass", "S Pass holder"],
  },
  degree: {
    Bachelor: ["Bachelor's degree", "Bachelors", "学士", "本科"],
    Master: ["Master's degree", "Masters", "硕士"],
  },
  highest_education: {
    Bachelor: ["Bachelor's degree", "本科"],
    Master: ["Master's degree", "硕士"],
  },
  employment_type: { Internship: ["Intern", "实习"], "Full time": ["Full-time", "全职"] },
  referral_source: {
    "Company website": ["Careers website", "公司官网"],
    Referral: ["Employee referral", "员工推荐"],
  },
};

const reuseGroups = {
  global:
    "chinese_name full_name legal_name first_name last_name middle_name preferred_name email phone phone_country_code address address_line2 city region postal_code country linkedin languages english_level skills school major degree graduation gpa highest_education education_start".split(
      " ",
    ),
  market: "work_pass needs_sponsorship work_authorized residency nationality".split(" "),
  type: "start_date notice_period expected_graduation".split(" "),
};

const labelsZh = {
  full_name: "姓名",
  legal_name: "法定姓名",
  first_name: "名",
  last_name: "姓",
  needs_sponsorship: "是否需要工作准证担保",
  work_authorized: "工作资格",
  expected_salary: "期望薪资",
  current_salary: "目前薪资",
  previous_salary: "上一份薪资",
  start_date: "可开始日期",
  work_pass: "工作准证",
  employer: "雇主",
  job_title: "职称",
  languages: "语言",
  certifications: "证书",
  highest_education: "最高学历",
};

export const COMMON_QUESTIONS = Object.freeze(
  rows.map(([id, valueType, kind, same, inverted]) => ({
    id,
    labelZh: labelsZh[id] ?? same.split("|").find((text) => /[\u3400-\u9fff]/u.test(text)),
    valueType,
    kind,
    reuse: Object.entries(reuseGroups).find(([, ids]) => ids.includes(id))?.[0] ?? "never",
    phrasings: [
      ...same.split("|").map((text) => ({ text, polarity: "same" })),
      ...(inverted ?? "")
        .split("|")
        .filter(Boolean)
        .map((text) => ({ text, polarity: "inverted" })),
    ],
    optionAliases: aliases[id] ?? {},
  })),
);

export function commonQuestion(text, field = {}) {
  const normalized = normalizeQuestion(text);
  if (normalized === "start date") {
    const category = sectionCategory(field);
    const id =
      category === "education"
        ? "education_start"
        : category === "employment"
          ? "employment_start"
          : null;
    if (!id) return null;
    return {
      common: COMMON_QUESTIONS.find((c) => c.id === id),
      phrasing: { text, normalized, polarity: "same" },
    };
  }
  for (const common of COMMON_QUESTIONS) {
    const phrasing = common.phrasings.find((p) => normalizeQuestion(p.text) === normalized);
    if (phrasing) {
      if (
        common.id === "graduation" &&
        /current|ongoing|pursuing|在读|在讀|当前|當前/iu.test(
          `${field.context ?? ""} ${field.hint ?? ""}`,
        )
      ) {
        if (/or most recent/iu.test(field.context ?? "")) return null;
        return {
          common: COMMON_QUESTIONS.find((c) => c.id === "expected_graduation"),
          phrasing: { ...phrasing, text, normalized },
        };
      }
      return { common, phrasing: { ...phrasing, text, normalized } };
    }
  }
  if (
    /\b(?:salary|compensation|pay|remuneration|package|ctc)\b|薪资|薪水|工资|待遇|月薪|年薪/iu.test(
      text,
    )
  ) {
    const id = /expected|desired|expectation|期望|希望|预期|預期/iu.test(text)
      ? "expected_salary"
      : /previous|last drawn|most recent|former|上一份|上份|离职前|離職前|原单位|原單位/iu.test(
            text,
          )
        ? "previous_salary"
        : /current|present|existing|目前|当前|當前|现时|現時/iu.test(text)
          ? "current_salary"
          : null;
    if (!id) return null;
    return {
      common: COMMON_QUESTIONS.find((c) => c.id === id),
      phrasing: { text, normalized, polarity: "same" },
    };
  }
  return null;
}
