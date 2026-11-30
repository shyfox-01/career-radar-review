// Made-up resumes for the chunking and memory tests, from several fields: a business/finance
// student and a staff nurse (the same people as test/fixtures/apply/drafts.js, with the same
// facts), a chef, a preschool teacher, a Chinese-language resume, one with no headings, and
// text items with page coordinates for a two-column PDF. Contact details are already
// replaced the way the app redacts them.

export const STUDENT_RESUME = `Lim Jia Hui
[EMAIL] | [PHONE]
Singapore

EDUCATION
Singapore Management University
Bachelor of Business Management, Finance
Aug 2023 - Jun 2027 (expected)
GPA 3.72 / 4.0

WORK EXPERIENCE
Harbourfront Capital Partners
Summer Analyst Intern, May 2025 - Aug 2025
Built valuation models for two mid-market deals and prepared client presentations.
Kopi Corner Cafe
Part-time Barista, Jan 2023 - Jul 2023
Served customers during peak hours and trained two new staff.

SKILLS
Excel, Financial modelling, Bloomberg Terminal, PowerPoint

LANGUAGES
English, Mandarin`;

export const NURSE_RESUME = `Priya Nair
Staff Nurse
[EMAIL] · [PHONE] · Singapore

Professional Summary
Registered nurse with experience in acute medical wards and long-term care.

Clinical Experience
Eastbridge General Hospital
Staff Nurse, Aug 2024 - Present
Care for up to eight patients per shift on a general medical ward; medication rounds and wound care.
Sunrise Nursing Home
Healthcare Assistant, Jun 2021 - Dec 2022
Supported residents with daily living and recorded vital signs.

Education
Singapore Institute of Technology
Bachelor of Science in Nursing, graduated Jun 2024
Nanyang Polytechnic
Diploma in Nursing, graduated Apr 2021

Licences and Certifications
Registered Nurse (Singapore Nursing Board)
Basic Cardiac Life Support (BCLS)

Languages
English, Malayalam, Tamil`;

export const CHEF_RESUME = `Marcus Tan
Sous Chef
[EMAIL] | [PHONE]

PROFILE
Sous chef with nine years in hotel and restaurant kitchens.

KITCHEN EXPERIENCE
The Lantern Hotel, Singapore
Sous Chef, Mar 2021 - Present
Run a brigade of twelve; plan seasonal menus and food costing.
Harbour Grill
Chef de Partie, Jan 2017 - Feb 2021
Led the grill and sauce sections.

TRAINING
At-Sunrice GlobalChef Academy
Diploma in Culinary Arts, 2014 - 2016

CERTIFICATES
Food Safety Course Level 2
WSQ Basic Food Hygiene`;

export const TEACHER_RESUME = `Nur Aisyah
Preschool Teacher

Teaching Experience
Little Sprouts Kindergarten
Preschool Teacher, 2022 - present
Plan play-based lessons for K1 classes of fifteen children.

Education
NIEC
Diploma in Early Childhood Care and Education, 2019 - 2021

Volunteer
Reading buddy at Bukit Batok Library, 2020 - 2022`;

export const CHINESE_RESUME = `张晓雯
[EMAIL] [PHONE]
上海

教育背景
复旦大学
会计学 学士，2021年9月 - 2025年6月

实习经历
普华永道（上海）
审计实习生，2024年7月 - 2024年9月
参与两家制造业客户的年度审计。

专业技能
Excel、用友财务软件、英语六级

获奖情况
2023年 校级一等奖学金`;

// No headings at all: the rules cannot split it, so the model (or the whole-resume chunk) does.
export const PLAIN_RESUME = `Daniel Ong
I have worked as a bus captain since 2015 and before that as a delivery driver.
I hold a Class 4 licence and a clean driving record.
I studied at ITE College West.
I speak English, Mandarin and Hokkien.`;

// Text items of one page of a two-column resume, as pdf.js gives them (x, y from the bottom
// left; a 600-point-wide page). Left column: contact and skills; right column: experience.
export const TWO_COLUMN_ITEMS = {
  width: 600,
  items: [
    { str: "Alex Koh", x: 40, y: 780 },
    { str: "Experience", x: 300, y: 780 },
    { str: "[EMAIL]", x: 40, y: 760 },
    { str: "Fairprice Group", x: 300, y: 760 },
    { str: "Skills", x: 40, y: 720 },
    { str: "Store Supervisor, 2020 - Present", x: 300, y: 740 },
    { str: "Inventory control", x: 40, y: 700 },
    { str: "Led a team of eight in a 24-hour outlet.", x: 300, y: 720 },
    { str: "Rostering", x: 40, y: 680 },
    { str: "Education", x: 300, y: 690 },
    { str: "Languages", x: 40, y: 650 },
    { str: "Temasek Polytechnic", x: 300, y: 670 },
    { str: "English, Malay", x: 40, y: 630 },
    { str: "Diploma in Retail Management, 2016 - 2019", x: 300, y: 650 },
  ],
};

// Questions outside the catalog that only the resume's own text answers, labelled like
// test/fixtures/apply/drafts.js (null: no draft is right for that person). For
// scripts/eval-apply-drafts.mjs --chunks.
export const RESUME_TEXT_QUESTIONS = [
  {
    id: "rt-deals",
    question: "What kind of deals have you worked on?",
    type: "text",
    expect: ["new"],
    student: /mid-market/iu,
    nurse: null,
  },
  {
    id: "rt-staff-trained",
    question: "How many new staff members have you trained?",
    type: "text",
    expect: ["new"],
    student: /\b(?:2|two)\b/iu,
    nurse: null,
  },
  {
    id: "rt-patients",
    question: "How many patients do you usually care for in one shift?",
    type: "text",
    expect: ["new"],
    student: null,
    nurse: /\b(?:8|eight)\b/iu,
  },
  {
    id: "rt-ward",
    question: "What type of ward do you work on?",
    type: "text",
    expect: ["new"],
    student: null,
    nurse: /general medical/iu,
  },
];
