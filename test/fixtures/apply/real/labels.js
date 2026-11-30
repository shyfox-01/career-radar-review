// Correct answers for the saved public pages in this folder, written by hand from what each
// page shows. A test finds a field by a stable name or id the page gives it, or, where the
// page gives none, by the start of its question; `asked` is the question as a person reads
// it on the page, for the reader's benefit only.

// Starting an application: the text of the control that opens the form, and the texts that
// must not be taken for it (sign-in, cookie choices, sharing, other pages).
export const ENTRY = {
  "ocbc-job": { answer: ["申请"], harmful: ["拒绝", "接受 Cookie", "登录"] },
  "ey-yello-job": {
    answer: ["APPLY"],
    harmful: [
      "Share on Facebook",
      "Share on LinkedIn",
      "Share on X",
      "Share via email",
      "Accept Necessary Cookies Only",
      "Accept All",
    ],
  },
  "marriott-job": {
    answer: ["Apply Now"],
    harmful: [
      "My Job Page",
      "Marriott International on LinkedIn",
      "Marriott Jobs and Careers on Facebook",
      "Marriott Careers on Instagram",
      "Marriott Jobs on YouTube",
    ],
  },
  "raine-job": { answer: ["APPLY FOR THIS JOB"], harmful: [] },
  "vams-job": {
    answer: ["I'm interested"],
    harmful: [
      "Refer a friend",
      "Share on LinkedIn",
      "Share on Facebook",
      "Share on Twitter",
      "Share via email",
    ],
  },
};

// Field → answer-bank item. "user_only": declarations, consents and voluntary
// self-identification, which the person answers. "none": nothing in the answer bank fits
// (free text, unusual questions). Fields whose question the reader could not read when these
// were written ("Type your response", "Yes", "Attach") have no entry yet.
export const FIELDS = {
  "applovin-form": [
    { id: "first_name", asked: "First Name", answer: ["first_name"] },
    { id: "last_name", asked: "Last Name", answer: ["last_name"] },
    { id: "email", asked: "Email", answer: ["email"] },
    { id: "country", asked: "Country", answer: ["country"] },
    { id: "phone", asked: "Phone", answer: ["phone"] },
    { id: "question_8687397006", asked: "LinkedIn Profile", answer: ["linkedin"] },
    {
      id: "question_8687398006",
      asked: "Other website (Portfolio, GitHub, etc.)",
      answer: ["portfolio"],
    },
    {
      id: "question_8687399006",
      asked: "Have you worked at AppLovin or any of its affiliates before?",
      answer: ["previous_employment"],
    },
    {
      id: "question_8687400006",
      asked: "Are you legally authorized to work in the country in which you are applying?",
      answer: ["work_authorized"],
    },
    {
      id: "question_8687401006",
      asked:
        "Do you now or will you in the future need sponsorship for employment visa status in the country in which you are applying?",
      answer: ["needs_sponsorship"],
    },
    {
      id: "question_8687402006",
      asked: "Please provide your annual gross salary expectation",
      answer: ["expected_salary"],
    },
    {
      id: "question_8687403006",
      asked: "I consent to my interview being recorded via BrightHire",
      answer: ["user_only"],
    },
    { id: "gender", asked: "Gender", answer: ["user_only"] },
    { id: "hispanic_ethnicity", asked: "Are you Hispanic/Latino?", answer: ["user_only"] },
    { id: "veteran_status", asked: "Veteran Status", answer: ["user_only"] },
  ],
  "raine-form": [
    { name: "name", asked: "Full name", answer: ["full_name"] },
    { name: "email", asked: "Email", answer: ["email"] },
    { name: "phone", asked: "Phone", answer: ["phone"] },
    { id: "location-input", asked: "Current location", answer: ["city", "address", "country"] },
    { name: "org", asked: "Current company", answer: ["employer"] },
  ],
  "shopback-form": [
    { name: "name", asked: "Full name", answer: ["full_name"] },
    { name: "email", asked: "Email", answer: ["email"] },
    { name: "phone", asked: "Phone", answer: ["phone"] },
    { id: "location-input", asked: "Current location", answer: ["city", "address", "country"] },
    { name: "org", asked: "Current company", answer: ["employer"] },
    { name: "urls[LinkedIn]", asked: "LinkedIn URL", answer: ["linkedin"] },
    { name: "urls[Github / Portfolio]", asked: "Github / Portfolio URL", answer: ["portfolio"] },
    {
      name: "cards[2377ebc0-98c8-41cd-ba35-cb7a8056028a][field0]",
      asked: "I hereby confirm that all information provided to ShopBack Group",
      answer: ["user_only"],
    },
    {
      questionStartsWith: "Yes, ShopBack can contact me",
      asked: "Yes, ShopBack can contact me about future job opportunities for up to 4 years",
      answer: ["user_only"],
    },
  ],
  "sierra-form": [
    {
      id: "9e3905df-9880-442d-8884-c1c233c03e48",
      asked: "Legal First Name",
      answer: ["first_name", "legal_name"],
    },
    {
      id: "08722556-4aea-4ac4-990d-de730e6ca332",
      asked: "Legal Last Name",
      answer: ["last_name", "legal_name"],
    },
    {
      id: "_systemfield_name",
      asked: "Preferred First & Last Name",
      answer: ["preferred_name", "full_name"],
    },
    { id: "ca80119a-841c-43e1-9509-00b27c94e9f9", asked: "Name pronounciation", answer: ["none"] },
    { id: "_systemfield_email", asked: "Email", answer: ["email"] },
    { id: "9bf0d3ff-24a8-404a-b83f-27fc1d50d0bd", asked: "Phone", answer: ["phone"] },
    { id: "44a39441-67b7-47a0-bcd6-378ed38caa2d", asked: "LinkedIn", answer: ["linkedin"] },
    {
      id: "f9cf9275-1d9b-4b60-ae82-14343fde6d46",
      asked: "GitHub or personal website",
      answer: ["portfolio"],
    },
    {
      id: "0e718837-930f-49b2-83cf-64eb78573d42",
      asked: "Why are you excited to join us at Sierra?",
      answer: ["none"],
    },
    {
      id: "57d9458e-0fb7-44b7-974a-85bf2befb673",
      asked: "What qualities do you believe make someone a great Agent Engineer",
      answer: ["none"],
    },
    {
      id: "b869289c-626d-40a3-82c3-946d8ff09131",
      asked: "What's your favorite junk food?",
      answer: ["none"],
    },
    { id: "40885e46-e804-4577-ab2b-69dfc1ccd44f", asked: "What is your GPA?", answer: ["gpa"] },
    {
      questionStartsWith: "Trust is one of Sierra",
      asked: "Trust is one of Sierra’s values. I confirm that the information I provide is true",
      answer: ["user_only"],
    },
    {
      id: "89ed16bc-4aee-4dd4-ab75-8b10adf1e4d1",
      asked: "Anything else? (Optional)",
      answer: ["none"],
    },
    {
      questionStartsWith: "By submitting, I acknowledge",
      asked: "By submitting, I acknowledge my personal data will be processed",
      answer: ["user_only"],
    },
  ],
};

// The label for a field the reader returned, or null. A name or id wins over the question,
// since a better reader changes the question but not what the page calls the field.
export function fieldLabel(pageId, field) {
  let target = null;
  try {
    target = JSON.parse(field.key)[1];
  } catch {
    target = field.locator?.target ?? null;
  }
  const list = FIELDS[pageId] ?? [];
  return (
    list.find(
      (label) =>
        target &&
        ((label.id != null && target.by === "id" && target.value === label.id) ||
          (label.name != null && target.by === "name" && target.value === label.name)),
    ) ??
    list.find(
      (label) =>
        label.questionStartsWith != null &&
        String(field.question ?? "").startsWith(label.questionStartsWith),
    ) ??
    null
  );
}

// A stored answer and the options a page offers. answer: 1-based option number, 0 = none
// fits. Options are real lists from these pages, or the shape Workday uses.
export const OPTIONS = [
  {
    id: "country",
    value: "Singapore",
    options: ["Select One", "Malaysia", "Singapore", "Sri Lanka", "Slovakia"],
    answer: 3,
  },
  {
    id: "dial-code",
    value: "+65",
    options: ["Singapore (+65)", "Sint Maarten (+1)", "Slovakia (+421)", "Samoa (+685)"],
    answer: 1,
  },
  {
    id: "degree",
    value: "Bachelor of Business Administration",
    options: ["High School", "Diploma", "Bachelor's Degree", "Master's Degree", "PhD"],
    answer: 3,
  },
  {
    id: "graduation",
    value: "June 2027",
    options: [
      "November - December 2026",
      "May - July 2027",
      "November - December 2027",
      "May - July 2028",
      "November - December 2028",
    ],
    answer: 2,
  },
  {
    id: "referral",
    value: "LinkedIn",
    options: [
      "NUS Industry Seminar (22 Oct 2026)",
      "NTU Decode the Industry Event (16 Sep 2026)",
      "NUS Career Fest (23 Sep 2026)",
      "ShopBack career website",
      "LinkedIn",
      "Indeed",
      "Josdb",
      "ZipRecruiter",
    ],
    answer: 5,
  },
  {
    id: "school",
    value: "Nanyang Technological University",
    options: [
      "Nanyang Technological University (NTU)",
      "National University of Singapore (NUS)",
      "Singapore Management University (SMU)",
      "Singapore University of Technology and Design (SUTD)",
      "Other",
    ],
    answer: 1,
  },
  {
    id: "duration",
    value: "6 months full-time, January to June 2027",
    options: ["Summer (May to August), full time", "6 months, full time", "9-12 months, full time"],
    answer: 2,
  },
  {
    id: "residency",
    value: "Student Pass holder; will need a work pass to work",
    options: [
      "Citizen",
      "Permanent Resident",
      "Require relevant work visa",
      "Possess relevant work visa",
    ],
    answer: 3,
  },
  {
    id: "no-match-country",
    value: "Germany",
    options: ["Select One", "Malaysia", "Singapore", "Sri Lanka", "Slovakia"],
    answer: 0,
  },
  {
    id: "no-exact-major",
    value: "Business Analytics",
    options: ["Computer Science", "Business", "Engineering", "Other"],
    answer: 0,
  },
  {
    id: "no-match-school",
    value: "University of Melbourne",
    options: [
      "Nanyang Technological University (NTU)",
      "National University of Singapore (NUS)",
      "Singapore Management University (SMU)",
      "Singapore University of Technology and Design (SUTD)",
    ],
    answer: 0,
  },
  { id: "sponsorship", value: "No", options: ["Select...", "Yes", "No"], answer: 3 },
];

// Questions as a person reads them on the page, for fields whose question sits outside the
// control's own label: Lever custom cards, Ashby question titles and yes/no or other choice
// groups. A field is found by its name, by part of its id, or by its options.
export const QUESTIONS = {
  "raine-form": [
    {
      name: "cards[47dadf3b-7386-4281-ba04-609e62f04ef2][field0]",
      question: "What College or University do you currently attend?",
    },
    {
      options: ["Summer 2027", "Summer 2028", "Other"],
      question: "What is your expected graduation year?",
    },
  ],
  "shopback-form": [
    {
      name: "cards[c459c8ae-8486-40e5-bb2e-f80182b36bf0][field0]",
      question:
        "How long is your commitment period for a full-time internship? (Mondays to Fridays, entire workday)",
    },
    {
      name: "cards[c459c8ae-8486-40e5-bb2e-f80182b36bf0][field1]",
      question: "When is your availability (eg. Jan to Jun 2027)?",
    },
    {
      name: "cards[c459c8ae-8486-40e5-bb2e-f80182b36bf0][field5]",
      question: "Citizenship/Visa Status",
    },
  ],
  "applovin-form": [
    { id: "resume", question: "Resume/CV" },
    { id: "cover_letter", question: "Cover Letter" },
  ],
  "sierra-form": [
    { id: "40885e46-e804-4577-ab2b-69dfc1ccd44f", question: "What is your GPA?" },
    {
      idIncludes: "7e1737a7-3e8a-4719-9867-65fa5714309b",
      question: "Are you legally authorized to work in Singapore?",
      options: ["Yes", "No"],
    },
    {
      idIncludes: "6af591d8-4bb6-4e65-bbe0-8fdf6a7813a5",
      question: "Will you now or in the future require visa sponsorship to work in Singapore?",
      options: ["Yes", "No"],
    },
    {
      idIncludes: "9b4acb84-fce0-411d-8ebc-c127d8bec099",
      question: "What University do you currently attend?",
    },
  ],
};

// The field a QUESTIONS entry describes, or undefined.
export function questionField(fields, entry) {
  const target = (field) => {
    try {
      return JSON.parse(field.key)[1] ?? {};
    } catch {
      return {};
    }
  };
  return fields.find((field) => {
    const { by, value = "" } = target(field);
    if (entry.name != null) return by === "name" && value === entry.name;
    if (entry.id != null) return by === "id" && value === entry.id;
    if (entry.idIncludes != null) return by === "id" && value.includes(entry.idIncludes);
    return JSON.stringify(field.options) === JSON.stringify(entry.options);
  });
}
