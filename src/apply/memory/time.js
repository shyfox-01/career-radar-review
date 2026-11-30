// Statuses that change with time ("studying now", "a current job") are never stored as values:
// they are worked out from the person's dates on the day they are needed. A record that holds
// for a while only (an answer to "Are you currently enrolled?") carries `validUntil` instead.

// What a record's dates say about it today: a job without an end date, or one ending later,
// is current; studies with an expected graduation still ahead are going on now. Read from all
// of the person's facts, so a record's status shows even when only some of its facts are sent.
// status: "studying" | "completed" | "current" | "ended" | "no_end" | null.
export function recordStatus(facts, today) {
  const out = new Map();
  const records = new Map();
  for (const fact of facts) {
    if (!["education", "employment"].includes(fact.sectionCategory) || fact.repeatIndex == null)
      continue;
    const key = `${fact.sectionCategory}:${fact.repeatIndex}`;
    records.set(key, [...(records.get(key) ?? []), fact]);
  }
  const later = (value) => String(value) >= today.slice(0, String(value).length);
  for (const [key, members] of records) {
    const [category, index] = key.split(":");
    const has = (id) => members.find((f) => f.commonId === id)?.value;
    let status = null;
    let note = "";
    if (category === "employment") {
      const end = has("employment_end");
      status = !end ? "no_end" : later(end) ? "current" : "ended";
      note = !end ? "no end date given" : later(end) ? "current" : `ended ${end}`;
    } else {
      const expected = has("expected_graduation");
      const done = has("graduation");
      // A graduation date still ahead is an expected one: resumes often list an ongoing
      // degree as "Graduation: Dec 2027".
      status =
        (expected && later(expected)) || (done && later(done))
          ? "studying"
          : done
            ? "completed"
            : null;
      note = status === "studying" ? "studying now" : done ? `completed ${done}` : "";
    }
    const where = `${category} record ${Number(index) + 1}${note ? `, ${note}` : ""}`;
    for (const fact of members) out.set(fact.id, { record: key, status, note: where });
  }
  // An expected graduation saved on its own (not inside a record) belongs to the one degree
  // going on now, when there is exactly one.
  const studying = [...records.keys()].filter(
    (key) => key.startsWith("education:") && out.get(records.get(key)[0].id)?.status === "studying",
  );
  const loose = facts.filter(
    (fact) =>
      fact.commonId === "expected_graduation" &&
      fact.repeatIndex == null &&
      String(fact.value ?? "") >= today.slice(0, String(fact.value ?? "").length),
  );
  if (studying.length === 1)
    for (const fact of loose) out.set(fact.id, out.get(records.get(studying[0])[0].id));
  return out;
}

// The same, under the name the memory layer uses: statuses of the person's records on a day.
export const statusOn = (facts, today) => recordStatus(facts, String(today).slice(0, 10));

// The statuses above, which are never a saved answer's value.
export const COMPUTED_STATUSES = Object.freeze([
  "studying",
  "completed",
  "current",
  "ended",
  "no_end",
]);
export const computedStatusValue = (value) =>
  typeof value === "string" && COMPUTED_STATUSES.includes(value.trim().toLowerCase());

// Whether a record holds on a day: not before `validFrom`, not after `validUntil`.
export function validOn(record, today) {
  const day = String(today).slice(0, 10);
  if (record?.validFrom && String(record.validFrom) > day) return false;
  if (record?.validUntil && day > String(record.validUntil).slice(0, day.length)) return false;
  return true;
}

// The day an answer about studying now stops holding: the expected graduation of the one
// degree going on today ("YYYY-MM" ends on that month's last day). Null when no single degree
// is going on, so such an answer is not kept at all.
export function studyingUntil(facts, today) {
  const day = String(today).slice(0, 10);
  const statuses = recordStatus(facts, day);
  const ongoing = new Map();
  for (const fact of facts) {
    const status = statuses.get(fact.id);
    if (status?.status !== "studying") continue;
    if (!["expected_graduation", "graduation"].includes(fact.commonId)) continue;
    ongoing.set(status.record, String(fact.value));
  }
  if (ongoing.size !== 1) return null;
  return endOfPeriod([...ongoing.values()][0]);
}

export function endOfPeriod(value) {
  const text = String(value ?? "");
  if (/^\d{4}-\d{2}-\d{2}$/u.test(text)) return text;
  if (/^\d{4}-\d{2}$/u.test(text)) {
    const [y, m] = text.split("-").map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${text}-${String(last).padStart(2, "0")}`;
  }
  if (/^\d{4}$/u.test(text)) return `${text}-12-31`;
  return null;
}
