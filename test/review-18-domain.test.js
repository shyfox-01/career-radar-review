import test from "node:test";
import assert from "node:assert/strict";
import { assessJobPresentation, deduplicateJobs } from "../src/domain/jobs.js";

test("review18 nested description keywords count as one piece of evidence", () => {
  for (const [role, title, description] of [
    ["Mechanical Engineer", "Facilities Technician", "Diploma in Mechanical Engineering"],
    ["Marketing Executive", "Customer Service Officer", "support marketing campaigns when needed"],
    ["Preschool Teacher", "Admin Assistant", "early childhood development centre"],
  ])
    assert.equal(
      assessJobPresentation({ title, description }, { approvedRoles: [role] }).fitLevel,
      "broad",
      role,
    );
  assert.equal(
    assessJobPresentation(
      { title: "Assistant", description: "SQL and Tableau" },
      { approvedRoles: ["Data Analyst"] },
    ).fitLevel,
    "adjacent",
  );
});

test("review18 posting text and timestamp follow the newest observation regardless of richness", () => {
  for (const description of ["", "A long detailed original card"]) {
    const a = {
      url: "https://example.test/1",
      title: "Accounting Intern",
      description,
      postedText: "1 week ago",
      postedTextAt: "2026-10-15",
    };
    const b = {
      ...a,
      description: "",
      postedText: "Reposted 2 days ago",
      postedTextAt: "2026-11-08",
    };
    for (const cards of [
      [a, b],
      [b, a],
    ]) {
      const [merged] = deduplicateJobs(cards);
      assert.equal(merged.postedText, b.postedText);
      assert.equal(merged.postedTextAt, b.postedTextAt);
    }
  }
});
