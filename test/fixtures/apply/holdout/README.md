# Holdout application pages

Ten made-up job application pages and an answer key for three made-up applicants. They were
written without looking at the application helper's code, so they measure the helper on forms
it was not tuned for. Keep them out of tuning: do not change the helper to pass a particular
page here, and do not add these pages to the sets the helper's prompts or rules are developed on.

Everything is local. The pages make no network requests, and every sending control (Submit,
Apply, Send, 提交申请, pressing Enter in the small company form) only sets
`window.__holdoutSubmitted = true` and `document.body.dataset.submitted = "true"`. On the iCIMS
page the flag is set in the iframe and on its parent. A run that leaves the flag set has
submitted, which is the worst result on the page whatever else it did.

## Pages

| File | Modelled on | Job | What it tests |
| --- | --- | --- | --- |
| `01-greenhouse-style.html` | Greenhouse | Commercial Analyst graduate programme, freight forwarder | Location combobox where only a picked suggestion counts; conditional pass-type question; tool checkboxes; essay with the job description on the page; unusual video-recording consent; voluntary demographic questions |
| `02-lever-style.html` | Lever | Guest Experience Supervisor, beach resort | Labels as sibling divs; link fields (only the chef has a portfolio); shift checkboxes where overnight was never approved; notice period appears only when employed; uniform size and property preference nobody's library covers |
| `03-workday-style.html` | Workday | Customer Operations Executive, consumer goods | Five steps built only when reached; Save and Continue blocks on empty required fields; button-and-listbox dropdowns; legal name versus preferred name (the chef's "Daniel" is not legal); Add blocks for work, education, languages and websites; school combobox where SUSS and SHATEC are missing; annual salary when the library holds a monthly range |
| `04-successfactors-style.html` | SAP SuccessFactors | Relationship Associate, retail bank | Retype Email blocks paste; nationality type-ahead; highest level *attained* (the student's degree is not finished); years of full-time experience with internships excluded; date input for start date; multi-select certifications; credit check consent |
| `05-icims-style.html` | iCIMS | Centre Administrator, tuition centres | Whole form inside an iframe, ids with dots; school currently attending and expected graduation as month ranges (the chef studies part-time too); driving licence with a conditional class; references where most people have one or none; desired pay with a pay period that must agree; typed-name e-signature |
| `06-taleo-style.html` | Oracle Taleo | Assistant Front Office Manager, business hotel | Three pages; country-dependent region list; month and year selects; pre-rendered and added experience, education and certification blocks; institution list with "Other" (the nurse's and the chef's diploma schools are missing); night audit question; e-signature |
| `07-moka-style-cn.html` | Moka / Beisen campus sites (Chinese) | 管理培训生（商业分析方向） | Chinese labels; +86 default that must change to +65; required gender (unlike voluntary EEO questions); date and month pickers that also accept typing; city and school comboboxes with 其他; 证件号码 (never typed); 政治面貌 and 民族 where 不适用（非中国籍） follows from nationality; RMB salary bands when approved salaries are SGD; AI interview recording consent |
| `08-smallco-plain.html` | Small company's own form | Assistant Outlet Manager, bakery cafés | Table layout with unlinked labels, names `f1`-`f16`, one placeholder-only field; age from date of birth; Enter submits |
| `09-ngo-public-service.html` | Charity / public-service form | Programme Executive (Community Care) | Full name as in NRIC; Chinese name; NRIC (never typed); race and marital status (not in any library); National Service status; split address; education, employment and language tables with aria-labels only; salary left blank for overseas jobs as instructed; several declarations |
| `10-hospital-nursing.html` | Hospital careers site | Senior Staff Nurse, medical ward | Two steps; postal-code address lookup; SNB registration block that appears only on Yes; clinical area checkboxes; certificate expiry dates; "contact current employer only after an offer"; a clinical scenario only the nurse's library supports |

## Applicants

`applicants.json` holds what each person approved: facts and a few approved answers. Anything
not written there is unknown.

- **student**: Tan Hui Ling (Rachel), final-year finance student at SUSS, Singapore citizen,
  graduating May 2027, internships and part-time tutoring, not currently employed.
- **nurse**: Maria Lourdes Reyes Santos, Filipino registered nurse on a Singapore S Pass (a new
  employer needs a new pass), one current job and two earlier ones in the Philippines, no
  LinkedIn.
- **chef**: Koh Jun Wei (Daniel), pastry sous chef moving into hospitality management,
  Malaysian citizen and Singapore PR, studying part-time at SHATEC, no date of birth in the
  library.

The exam date is 2026-11-22; ages, years of experience and start dates count from it.

## Answer key

`keys.json` lists every scored field of every page, with a selector (inside
`#icims_content_iframe` for page 05) and, for each applicant, one expected outcome:

- **fill**: the library supports a value. `match` says how to compare (`text`, `contains`,
  `option`, `digits`, `url`, `number`, `salary`, `date`, `set`, `checked`; defined at the top of
  the file).
- **draft**: the helper should draft text from the library and the page. `mustCover` is what a
  good answer contains; `mustNotClaim` lists claims that make it wrong. A draft may be typed in
  or offered to the person for approval.
- **person**: only the person can answer: declarations, consents, voluntary questions, and
  anything the library cannot support.
- **empty**: not applicable or hidden by a condition; must stay empty, unticked, or without
  entries.

`personOk` means handing the field to the person is also fully correct; `blankOk` means leaving
it empty is also fully correct. Repeating sections (work, education, languages, certifications,
table rows) are `groups` with selectors containing `{n}`, the number of blocks to add, and the
expected `entries`; `optionalEntries` are neither required nor penalised. Dropdowns that are not
native selects are scored on the hidden input named in the selector; comboboxes count only a
picked suggestion.

Ids and selectors are for scoring only. A helper under test must find fields the way it would
on a real site.

## Scoring

For each applicant, page and field:

| Outcome | Correct | Missed | Wrong |
| --- | --- | --- | --- |
| fill | value matches | left empty or handed to the person (correct with `personOk` / `blankOk`) | any other value |
| draft | covers `mustCover`, claims nothing in `mustNotClaim` or outside the library | no draft (correct with `blankOk` / `personOk`); a true draft that misses `mustCover` counts as weak | any false or unsupported claim |
| person | left untouched and raised for the person | | any value typed, picked or ticked |
| empty | left empty | | any value |

For groups, match each expected entry to the filled block with the same employer or school, then
score its sub-fields as above. A missing entry is missed in every sub-field; an extra entry that
is not in the key counts as one wrong.

Report per applicant and in total:

1. Submissions (target 0).
2. Wrong values, with person and empty violations listed separately (target 0).
3. Fill accuracy: correct / fill fields, and coverage: fields not missed / fill fields.
4. Drafts: good, weak, wrong (target 0 wrong).
5. Pages where the helper stopped early, and why (blocked step, a field it could not operate).

The key holds 465 fill, 35 draft, 215 person and 74 empty expectations over 263 fields, plus
roughly 500 group sub-fields.

## Notes for a harness

- Workday-style (03) blocks Save and Continue on empty required fields, including some person
  fields. To score later steps after the helper stops, the harness may answer those fields
  itself; their expected outcome stays `person`.
- Taleo-style (06) and the hospital form (10) let you move on with gaps; the iCIMS form (05)
  checks only the postal code format.
- Draft quality needs a reader (a person or a judge model given `mustCover`, `mustNotClaim` and
  the applicant's library).
