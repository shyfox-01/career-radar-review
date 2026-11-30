import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildRoleCatalog } from "../scripts/build-role-catalog.mjs";

const curation = JSON.parse(
  readFileSync(new URL("../scripts/role-curation.json", import.meta.url), "utf8"),
);

test("manual occupations keep zero employers and only curated terms even on an exact title", () => {
  const roles = curation.filter((role) => role.manual);
  assert.ok(roles.length >= 30 && roles.length <= 60);
  const cards = roles.flatMap((role) =>
    [role.title, ...role.aliases].map((title) => ({
      title,
      company: "Example",
      skills: ["unrelated skill"],
    })),
  );
  const { catalog } = buildRoleCatalog(cards, curation);
  for (const role of roles) {
    assert.deepEqual(role.stems, [], role.title);
    for (const code of [role.isco08].flat()) assert.match(code, /^\d{4}$/u, role.title);
    assert.ok(role.keywords.length >= 4 && role.keywords.length <= 8, role.title);
    const built = catalog.find((entry) => entry.id === role.id);
    assert.equal(built.employers, 0, role.title);
    assert.deepEqual(built.aliases, role.aliases, role.title);
    assert.deepEqual(built.keywords, role.keywords, role.title);
  }
});

test("rebuilding cannot relearn terms rejected for cross-industry matches", () => {
  const cards = Array.from({ length: 6 }, (_, index) => ({
    title: "Registered Nurse",
    company: `Hospital ${index}`,
    skills: ["infection control", "patient care", "theatre", "hospital nursing"],
  }));
  cards.push(
    ...Array.from({ length: 30 }, (_, index) => ({
      title: "Accounts Assistant",
      company: `Office ${index}`,
      skills: ["bank reconciliation"],
    })),
  );
  const role = buildRoleCatalog(cards, curation).catalog.find((r) => r.id === "registered_nurse");
  for (const word of ["infection control", "patient care", "theatre"])
    assert.ok(!role.keywords.includes(word), word);
  assert.ok(role.keywords.includes("hospital nursing"));
});

test("the five mixed groups route original titles by subClassification or categories", () => {
  const cases = [
    ["Account Assistant", "Financial Accounting & Reporting", "accounts_executive"],
    ["Account Executive", "Bookkeeping & Small Practice Accounting", "accounts_executive"],
    ["Account Executive", "New Business Development", "account_executive"],
    ["Account Executive", "Public Relations & Corporate Affairs", "account_executive"],
    ["Account Executive", "Insurance", "account_executive"],
    ["Product Designer", "Industrial Design", "industrial_designer"],
    ["Product/Graphic Designer (Display/Standee)", "Graphic Design", "graphic_designer"],
    ["Real Estate Executive", "Law Clerks & Paralegals", "legal_executive"],
    ["Senior Associate - Real Estate, Singapore", "Legal", "legal_executive"],
    ["Real Estate Associate", "Commercial Sales, Leasing & Property Mgmt", "real_estate_executive"],
    ["Security Manager", "Security Services", "security_manager"],
    ["Security Manager", "Security and Investigation", "security_manager"],
    ["Security Manager", "Information Technology", "cybersecurity_manager"],
    [
      "Product Specialist",
      "Pharmaceuticals & Medical Devices",
      "pharmaceutical_product_specialist",
    ],
    ["Product Executive", "Product Management & Development", "product_executive"],
    ["Product Officer", "Actuarial", "product_executive"],
    ["Senior Product Executive", "Purchasing, Procurement & Inventory", "product_executive"],
  ];
  for (const [title, field, id] of cases) {
    for (const fields of [
      { subClassification: field },
      { categories: ["Other", field.toUpperCase()] },
    ]) {
      const { catalog, matched } = buildRoleCatalog(
        [{ title, company: "Example", ...fields }],
        curation,
      );
      assert.equal(matched, 1, `${title}: ${field}`);
      assert.deepEqual(
        catalog.filter((role) => role.employers).map((role) => role.id),
        [id],
      );
    }
  }
});

test("a split with missing, unknown or conflicting fields cannot bypass routing through its title", () => {
  for (const title of [
    "Account Executive",
    "Product Designer",
    "Real Estate Executive",
    "Security Manager",
    "Product Executive",
  ]) {
    for (const categories of [[], ["Unknown field"]]) {
      assert.equal(
        buildRoleCatalog([{ title, company: "Example", categories }], curation).matched,
        0,
        title,
      );
    }
  }
  assert.equal(
    buildRoleCatalog(
      [
        {
          title: "Security Manager",
          company: "Example",
          categories: ["Security Services", "Information Technology"],
        },
      ],
      curation,
    ).matched,
    0,
  );
});

test("plain stems and title fallbacks still work, and duplicate postings count once", () => {
  const cards = [
    { title: "Accounts Executive", company: "Example" },
    { title: "Senior Accounts Executive", company: "EXAMPLE" },
    { title: "Civil Engineer", company: "Builder" },
  ];
  const { catalog, matched, total } = buildRoleCatalog(cards, curation);
  assert.equal(matched, 2);
  assert.equal(total, 2);
  assert.equal(catalog.find((role) => role.id === "accounts_executive").employers, 1);
  assert.equal(catalog.find((role) => role.id === "civil_engineer").employers, 1);
});

test("learning keeps specific skills and phrases without broad title words or one-word aliases", () => {
  const broad = [
    "sales",
    "sale",
    "engineer",
    "engineering",
    "technician",
    "customer",
    "data",
    "research",
    "media",
    "social",
    "project",
  ];
  const cards = Array.from({ length: 5 }, (_, index) => ({
    title: "Sales Engineer",
    company: `Employer ${index}`,
    skills: [...broad, "plc", "industrial automation", "brand awareness", "brand"],
  }));
  const background = Array.from({ length: 5 }, (_, index) => ({
    title: "Registered Nurse",
    company: `Hospital ${index}`,
    skills: ["patient care"],
  }));
  const { catalog } = buildRoleCatalog([...cards, ...background], curation);
  const role = catalog.find((role) => role.id === "sales_engineer");
  for (const word of [...broad, "brand"]) assert.ok(!role.keywords.includes(word), word);
  for (const term of ["plc", "industrial automation", "brand awareness"])
    assert.ok(role.keywords.includes(term), term);
  const salesCards = cards.map((card) => ({ ...card, title: "Sales" }));
  const sales = buildRoleCatalog(salesCards, curation).catalog.find(
    (role) => role.id === "sales_executive",
  );
  assert.ok(!sales.aliases.includes("sales"));
});

test("learning uses body phrases and skill tags, never body singletons or category names", () => {
  const roles = [
    { id: "chemist", title: "Chemist", keywords: ["overall", "lead", "strategy"] },
    { id: "baker", title: "Baker", keywords: [] },
  ];
  const cards = Array.from({ length: 5 }, (_, index) => ({
    title: "Chemist",
    company: `Lab ${index}`,
    description: "Spectroscopy and chromatography. Molecular diagnostics and protein purification.",
    skills: ["titration"],
  }));
  const background = Array.from({ length: 20 }, (_, index) => ({
    title: "Baker",
    company: `Bakery ${index}`,
  }));
  const keywords = (input) =>
    buildRoleCatalog([...input, ...background], roles).catalog[0].keywords;
  const learned = keywords(cards);
  for (const term of [
    "molecular diagnostics",
    "protein purification",
    "titration",
    ...roles[0].keywords,
  ])
    assert.ok(learned.includes(term), term);
  for (const term of ["spectroscopy", "chromatography"]) assert.ok(!learned.includes(term), term);
  for (const fields of [
    { subClassification: "general/business unit" },
    { classification: "Executive Leadership" },
    { categories: ["Corporate Direction"] },
  ])
    assert.deepEqual(keywords(cards.map((card) => ({ ...card, ...fields }))), learned);
});

test("advertising words and wholly generic phrases are not learned, including from skills", () => {
  const roles = [
    { id: "chemist", title: "Chemist", keywords: ["overall", "lead", "strategy"] },
    { id: "baker", title: "Baker", keywords: [] },
  ];
  const generic = [
    "lead",
    "drive",
    "develop",
    "oversee",
    "overall",
    "performance",
    "strategy",
    "operational",
    "deliver",
    "coordinate",
    "maintain",
    "ensure",
    "achieve",
    "improve",
    "looking",
    "seeking",
    "build",
    "execution",
    "adaptability",
    "leadership",
    "teamwork",
    "relationships",
    "attentive",
    "patience",
    "creativity",
    "direction",
    "overall performance",
    "strategic execution",
    "operational leadership",
    "develop strategy",
  ];
  for (const term of generic) {
    const cards = Array.from({ length: 5 }, (_, index) => ({
      title: "Chemist",
      company: `Lab ${index}`,
      description: term,
      skills: [term],
    }));
    const background = Array.from({ length: 20 }, (_, index) => ({
      title: "Baker",
      company: `Bakery ${index}`,
    }));
    assert.deepEqual(
      buildRoleCatalog([...cards, ...background], roles).catalog[0].keywords,
      roles[0].keywords,
      term,
    );
  }
});

test("field-dependent spellings are not learned as aliases shared by unrelated roles", () => {
  const cards = Array.from({ length: 4 }, (_, index) => ({
    title: "Account Associate",
    company: `Employer ${index}`,
    subClassification:
      index < 2 ? "Bookkeeping & Small Practice Accounting" : "New Business Development",
  }));
  const { catalog, matched } = buildRoleCatalog(cards, curation);
  assert.equal(matched, 4);
  for (const id of ["accounts_executive", "account_executive"]) {
    const role = catalog.find((role) => role.id === id);
    assert.equal(role.employers, 2);
    assert.ok(!role.aliases.includes("account associate"));
  }
});

test("deep-sample mixed titles route by industry and abstain on conflicting categories", () => {
  for (const [title, firstField, firstId, secondField, secondId] of [
    [
      "Financial Consultant",
      "Insurance",
      "insurance_agent",
      "Banking and Finance",
      "financial_advisor",
    ],
    [
      "Design Architect",
      "Architecture / Interior Design",
      "architect",
      "Information Technology",
      "solutions_architect",
    ],
    [
      "Operator",
      "Machine Operators",
      "production_operator",
      "Sales / Retail",
      "retail_sales_associate",
    ],
    ["Coach", "Coaching & Instruction", "sports_coach", "Social Services", "youth_worker"],
  ]) {
    for (const [field, id] of [
      [firstField, firstId],
      [secondField, secondId],
    ]) {
      const result = buildRoleCatalog(
        [{ title, company: "Example", categories: [field] }],
        curation,
      );
      assert.deepEqual(
        result.catalog.filter((role) => role.employers).map((role) => role.id),
        [id],
      );
    }
    for (const categories of [[], ["Unknown field"], [firstField, secondField]]) {
      assert.equal(
        buildRoleCatalog([{ title, company: "Example", categories }], curation).matched,
        0,
        title,
      );
    }
  }
});
