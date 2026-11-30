import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { localizeRoleTerm, suggestRoles } from "../src/domain/roles.js";
import { TECH_TITLE } from "./role-resumes.js";

const curation = JSON.parse(
  readFileSync(new URL("../scripts/role-curation.json", import.meta.url), "utf8"),
);

test("supplemented occupations are searchable by their everyday English and Chinese names", () => {
  for (const role of curation.filter((entry) => entry.manual)) {
    for (const name of [role.title, role.zh, ...role.aliases]) {
      const suggestions = suggestRoles({ resumeText: name });
      assert.ok(
        suggestions.slice(0, 3).some((item) => item.id === role.id),
        name,
      );
      assert.ok(!suggestions.some((item) => TECH_TITLE.test(item.title)), name);
      // Chinese input already is a useful local search phrase and is kept as written.
      assert.equal(localizeRoleTerm(name, "CN"), /\p{Script=Han}/u.test(name) ? name : role.zh);
    }
  }
});

test("common alternate names reuse existing occupations and Chinese searches", () => {
  for (const [name, id, zh] of [
    ["property agent", "real_estate_executive", "房地产专员"],
    ["life insurance agent", "insurance_agent", "保险代理人"],
    ["esthetician", "beautician", "美容师"],
    ["bookkeeper", "accounts_executive", "会计"],
    ["gardener", "horticulturist", "园艺师"],
    ["vet assistant", "veterinary_nurse", "宠物护士"],
    ["joiner", "carpenter", "木工"],
    ["janitor", "cleaner", "保洁员"],
    ["van driver", "delivery_driver", "配送司机"],
    ["ticketing agent", "travel_consultant", "旅游顾问"],
    ["proofreader", "editor", "编辑"],
    ["dishwasher", "kitchen_assistant", "帮厨"],
    ["nursing aide", "healthcare_assistant", "护工"],
    ["pastry chef", "baker", "烘焙师"],
  ]) {
    assert.ok(
      suggestRoles({ resumeText: name })
        .slice(0, 3)
        .some((role) => role.id === id),
      name,
    );
    assert.equal(localizeRoleTerm(name, "CN"), zh, name);
  }
});

const crossIndustry = [
  [
    "Veterinary nurse: patient care, nursing care, medication administration and infection control for cats and dogs.",
    "veterinary_nurse",
    /Registered Nurse|Enrolled Nurse|Dental Assistant|Occupational Therapist|Nurse Educator|Healthcare Assistant/u,
  ],
  ["宠物护士，负责护理、给药和手术配合。", "veterinary_nurse", /Registered Nurse|Enrolled Nurse/u],
  [
    "Veterinary assistant with nursing care and infection control for animals.",
    "veterinary_nurse",
    /Registered Nurse|Enrolled Nurse|Nurse Educator/u,
  ],
  [
    "Dental nurse with patient care, nursing care and infection control.",
    "dental_assistant",
    /Registered Nurse|Enrolled Nurse|Nurse Educator/u,
  ],
  ["Video editor: editing, writing captions and publishing videos.", "video_producer", /^Editor$/u],
  [
    "Hairdresser: hair cutting, hair colouring, blow drying and hair perming.",
    "hairdresser",
    /Nurse|Engineer/u,
  ],
  [
    "Motor mechanic: engine diagnostics, brake pad replacement, electrical troubleshooting and vehicle servicing.",
    "motor_vehicle_mechanic",
    /Engineer/u,
  ],
  [
    "Tour guide: guided tours, tour commentary, theatre visits, photography and passenger safety.",
    "tour_guide",
    /Nurse|Therapist/u,
  ],
  [
    "Interpreter: consecutive interpreting, liaison interpreting, clinical appointments and legal documents.",
    "interpreter",
    /Nurse|Legal|Clinic/u,
  ],
  [
    "Journalist: source interviews, news gathering, writing and publishing reports.",
    "journalist",
    /Engineer|Nurse|Copywriter/u,
  ],
  [
    "Domestic helper: household cleaning, family laundry, personal care and hygiene.",
    "domestic_helper",
    /Nurse|Healthcare|Pharmacist/u,
  ],
  ["Baker: bread making, baking and quality control.", "baker", /Cook|Radiographer|Engineer/u],
  [
    "Printing machine operator: offset printing, press registration, quality assurance and quality control.",
    "printing_machine_operator",
    /Radiographer|Pharmacist|Regulatory Affairs/u,
  ],
  [
    "Insurance agent: financial planning, presentation skills and policy renewals.",
    "insurance_agent",
    /Nurse|Engineer/u,
  ],
];

test("everyday cross-industry language does not supply unrelated occupation evidence", () => {
  for (const [resumeText, expected, avoid] of crossIndustry) {
    const roles = suggestRoles({ resumeText });
    assert.ok(
      roles.slice(0, 3).some((role) => role.id === expected),
      resumeText,
    );
    assert.deepEqual(
      roles
        .filter((role) => avoid.test(role.title) || TECH_TITLE.test(role.title))
        .map((role) => [role.title, role.evidence]),
      [],
      resumeText,
    );
  }
});

test("specific titles do not hide a separate job elsewhere in a mixed career resume", () => {
  for (const [resumeText, expected] of [
    [
      "Veterinary nurse now. Previously a registered nurse in a medical ward.",
      ["veterinary_nurse", "registered_nurse"],
    ],
    ["宠物护士，曾任护士。", ["veterinary_nurse", "registered_nurse"]],
    ["Video editor now. Previously an editor in book publishing.", ["video_producer", "editor"]],
  ]) {
    const ids = suggestRoles({ resumeText }).map((role) => role.id);
    for (const id of expected) assert.ok(ids.includes(id), `${resumeText}: ${id}`);
  }
});

test("job duties can identify manual occupations without an explicit title", () => {
  for (const [resumeText, expected] of [
    ["Hair cutting, blow drying and hair perming in a small salon.", "hairdresser"],
    ["Engine diagnostics, brake pad replacement and vehicle servicing.", "motor_vehicle_mechanic"],
    ["Document translation using translation memory and bilingual proofreading.", "translator"],
    ["Consecutive interpreting and liaison interpreting for business visitors.", "interpreter"],
    ["Guided tours and tour commentary for overseas visitors.", "tour_guide"],
    ["Forklift operation and pallet stacking in a depot.", "forklift_operator"],
    ["种植基地的农作物采收和秧苗移栽。", "crop_farm_worker"],
  ])
    assert.equal(suggestRoles({ resumeText })[0]?.id, expected, resumeText);
});

test("equal evidence ranks a sampled occupation before a manual supplement", () => {
  const roles = suggestRoles({ resumeText: "Courier. Bank Teller." });
  const bank = roles.find((role) => role.id === "bank_teller");
  const courier = roles.find((role) => role.id === "courier");
  assert.ok(bank && courier);
  assert.equal(bank.score, courier.score);
  assert.ok(roles.indexOf(bank) < roles.indexOf(courier));
});
