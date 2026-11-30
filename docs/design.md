# Design

## Shape of the program

A local HTTP server holds the workspace and the domain logic. A desktop shell starts that
server on a random loopback port, hands the window a per-launch session token in an
HttpOnly cookie, and owns the isolated browser sessions that read job sites. The same
server runs standalone in a browser, without source reading or the application runtime.

| Path | Responsibility |
| --- | --- |
| `src/server.js` | HTTP API, AI settings and status |
| `src/discovery.js` | One discovery run: batch selection, native readers, AI screening, checkpoints |
| `src/domain/` | Resume redaction, role suggestion, search planning, deduplication, timeline, exports |
| `src/resume/` | PDF, DOCX, Markdown and plain-text extraction |
| `src/sources/` | The source catalog and the readers that scan them |
| `src/ai/` | AI connections: presets, API and CLI clients, batched screening, usage limits, verdict cache, key storage |
| `src/providers/` | The local model: an Ollama client, the source searches, and the agent mode's tool-calling loop |
| `src/store/` | Atomic JSON workspace persistence, outside tracked source |
| `src/desktop/` | Electron shell, isolated source sessions, navigation policy |
| `public/` | The workspace: a top bar with the AI in use; a sidebar with the three setup steps, each folded to one line once done, and the daily search-and-follow-up page; one view at a time chosen by the address (`#/jobs`, `#/profile`, `#/targets`, `#/sources`, `#/ai`) |

## Job types and filters

The job table shows Type between Company and Source. Listing-stated internship, full-time
and part-time types take priority and use solid tags. A dashed tag means only one search
type found the job, so the original listing needs confirmation. Jobs found by both search
types, and jobs without type evidence, show an unlabelled tag. Expanded details state
whether a displayed type comes from the listing or search conditions.

An explicit internship, full-time or part-time title counts as listing evidence. Saved
jobs with an unknown type also use their title before search conditions. A title offering
both full-time and part-time defers to site labels, then to search conditions when no
listing type can be determined.

Fit and type filters combine, with each group's counts reflecting the other selection and
the current status and visibility filters. Empty part-time and unlabelled buttons hide
unless selected. Selections last only while the page is open; narrow windows wrap the toolbar.

Excel uses the same displayed types and evidence. Each recommended job appears once in an
All type sheet or the unconfirmed sheet, and may also appear in a ranked application sheet
and Details. See the offline workbook contract below.

## Offline Excel workbook and import

Application status is primarily maintained in the App. Opening a title link or “打开原帖”
marks a new job viewed without a notification, with a conditional update inside the store's
transaction to avoid overwriting another tab's progress. This automatic path changes only
`status`; it does not set `everTracked` or a status timestamp. Viewed alone is not tracking:
the visibility exemption requires saved/applied/interview/offer/rejected or `everTracked === true`.
In shortlist mode, applied,
interview, offer and rejected remove the job from the list. A toast offers undo to the
previous status and tracking fields; it announces a replacement only if a new candidate
actually entered. Removing the row moves focus to Undo; undo restores focus to that row.
Each toast has a sequence number, removes its button when hidden, and pauses its remaining
countdown while hovered or focused. A subsequent status action invalidates the old undo;
the store also checks the expected status, timestamp and revision atomically. Toasts are
click-through except for the visible action button.

`src/domain/xlsx.js` generates a standalone offline copy, not a live connection. The first
row states the export date and explains that file edits must be imported in the App to be
remembered (Search coverage uses its role metadata instead). This row is merged through the
last visible column, pale grey, 9pt grey text and 22pt high. Row 2 contains pale headers with
a medium bottom border and is 26pt high; both rows are frozen and filtering starts at row 2.
The columns through the job title are also frozen: two in Shortlist, one in All. Every sheet
selects A3. All cells use Microsoft YaHei (微软雅黑, charset 134), with 10pt body/bold headers,
22pt data rows, vertical centring and no wrapping.

Sheet order and columns (all controlled labels and coded values are Chinese):

| Sheets | Columns |
| --- | --- |
| 投递清单·实习、投递清单·正式、投递清单·兼职、投递清单·类型待确认 | 排名、职位、公司、链接、状态、发布日期、分数、分数说明、编号（隐藏） |
| 全部·实习、全部·正式、全部·兼职 | 职位、公司、链接、状态、发布日期、匹配、清单排名、编号（隐藏） |
| 待复核、类型待确认 | Original diagnostic fields, plus editable status and approximate date; review includes 复核原因 |
| 搜索覆盖 | 搜索任务、已读页数、去重职位数、是否完成、停止原因、继续位置 |
| 详细信息 | 编号、职位、公司、地点、类型、类型依据、来源、链接地址、发布时间（原文）、时长、核验状态、匹配、匹配依据、AI 匹配理由、AI 欠缺条件、数据提示、原始公司字段、地区 |

Only listed jobs enter application sheets, in rank order; empty application sheets are
omitted. All sheets retain the previous export's non-review population, sorted by fit,
shortlist points, then posting age. The part-time All sheet is omitted when empty.
Market inference uses a valid `job.market`, then the source catalog's market, then the job's
search task market, then the search plan's sole known market. Only SG/CN/HK count as known.
One known exported market means no region suffix, and unresolved jobs share that market.
Multiple known markets split sheets with Chinese region names; unresolved/invalid codes
share one 地区待确认 bucket, so unknown codes cannot create duplicate sheet names. Manual,
CSV and Excel additions persist inferred markets. Details includes a 地区 column to preserve
the market even when a single-region workbook has no region in its sheet names.
Primary sheets have no location or type column. Sheet names are
at most 31 characters and exclude Excel's forbidden characters. Auxiliary diagnostics retain
location and type; Details contains every job once across its region sheets.

Widths are rank/score 6, title 60, company 26, apply link 15, status 10, ID 12, posting date 11,
score explanation 46, fit 9 and shortlist rank 10. Score explanations use shorter labels
separated by “ · ” and 9pt grey text. IDs remain stored but hidden only on primary sheets;
auxiliary sheets show them. Primary sheets hide gridlines, use thin grey bottom borders and
formula-based alternating fills (`MOD(ROW(),2)=0`) over visible data columns. Status cellIs
rules have higher priority than striping; All also colours fit labels. Shortlist tabs are teal
and All tabs slate. Auxiliary sheets retain gridlines without stripes or tab colours.
Links are validated first: only HTTP(S), no credentials,
and at most 2079 characters in the normalized URL. Usable links show “在 {网站} 打开”, using
the catalog name without a trailing “ Jobs”; manual/unknown origins show “打开”. Unusable
links show “无可用链接” without hyperlink styling. Details retains the literal URL, including
overlong addresses. Status cells have the seven Chinese choices. Export dates, download
filenames and approximate posting dates use the machine's local calendar. Explicit posting
timestamps/dates are formatted directly; relative labels use `postedAgeDays` at observation
time and subtract local calendar days from that observation (or export time when unknown).
Dates are saved as YYYY-MM-DD, blank when unknown. Source free text (including
the explicitly requested original posting text and raw company field) is preserved, not
translated by an AI. All strings remain OOXML inline strings, including formula prefixes.
Export and decoded import text filter the XML 1.0 Char range, including forbidden BMP
noncharacters and lone surrogates; valid supplementary characters survive.

CSV/XLSX download names are `Career Radar 职位 YYYY-MM-DD HHmm.ext`, with RFC 5987
`filename*` and an ASCII `filename` fallback. The desktop session handles only its own
window's exact local export routes. It cancels the initial item, calls `showSaveDialog`, then
issues one internally identified download so `setSavePath` runs synchronously in
`will-download`. Successful saves remember the directory in `export-settings.json` under
the desktop data root; otherwise the dialog defaults to Documents. Only a completed export
on Windows attempts to unlink that file's `:Zone.Identifier`, ignoring errors. A narrow
preload bridge delivers the saved path and lets the main frame reveal the last saved export
by its opaque ID; the renderer cannot request arbitrary filesystem paths. Unrelated downloads
and recruitment-site sessions are untouched. Browser downloads retain the browser's normal
save and source-marking behaviour.

Search coverage puts `已确认岗位（导入时使用，请不要改）：[...]` (a JSON array) in its merged first row, using approvedRoles
or profile.roleTitles when none are approved. JSON preserves punctuation inside role names.
If the receiving workspace has neither approvedRoles nor profile.roleTitles, import saves
up to twelve distinct nonempty file roles as approvedRoles before normalizing jobs and
recalculating the shortlist. Existing workspace roles are retained. A plan spanning several
known markets includes the original task's region in every coverage label, even when the
exported jobs themselves have only one market.

`POST /api/workspaces/:id/import.xlsx` accepts bytes and `x-filename`, using existing JSZip.
It reads workbook relationships, shared/rich/inline strings, sparse cells, hyperlink targets
and plain URLs. The first twenty worksheet rows are searched for 职位 + 状态/投递状态 headers;
previous long Chinese and early bilingual headers also work. Details supplies type/source/location/original posting
metadata by ID or canonical URL, without adding another status row. Its URL fills a missing
link before grouping; a conflicting URL prevents ID-based detail enrichment. Type otherwise comes
from the sheet name. Unknown statuses are treated as blank. Numeric Excel posting dates
support the 1900 and 1904 date systems.

Job-like sheets starting with 投递清单、全部、待复核、类型待确认 that lack a recognized header
are listed in `unreadSheets`; unrelated notes/coverage/detail sheets are not. If no status
sheet is recognized (even if Details was readable), return 400 with
“没有在文件里找到 Career Radar 导出的职位表（需要有“职位”和“投递状态”两列），没有导入任何内容”.
No jobs, roles or importHistory are written. A recognized header-only job sheet is valid.

Rows with valid canonical URLs group by URL; otherwise they use record IDs. An ID is a
same-job hint only when there is no conflicting valid URL. A copied row retaining an ID
but changing its URL therefore matches that URL or adds a separate job. Each group's furthest
non-new status wins. Progress is **new < viewed < saved < applied < interview < offer <
rejected** (新职位、已查看、已收藏、已投递、面试中、已获 Offer、未通过). Rejected always wins.
Workspace lookup tries a compatible ID then canonical URL. Equal, blank or new file statuses do nothing;
a later file status sets `statusUpdatedAt` and `everTracked`; an earlier one keeps the App
status and increments `keptApp`. Multiple file groups resolving to one workspace job are
combined before counts or writes, so sheet order cannot change the result.

Unmatched jobs with title and a valid HTTP(S) link pass through `normalizeImportedJobs`
and `deduplicateJobs`, carrying company, type, status and posting date; foreign IDs are
replaced with local IDs. Unmatched rows without title/link are counted as skipped. Reimport
uses canonical links, so a friend can send a file to an empty workspace without creating
duplicates on the next import. The response contains `workspace` and
`summary: { rows, jobs, updated, keptApp, added, skipped, adoptedRoles, unreadSheets }`: rows counts editable data rows
before deduplication, jobs counts unique usable matched/new jobs, and updated/keptApp/added
count jobs. `importHistory` records the filename, timestamp and summary. Import shares the
existing workspace mutation lock and returns 409 during a search. The UI refreshes after
import and reports updated, added, retained and skipped counts, plus
“已采用文件里的 N 个岗位排投递清单” and “这些表没找到表头，没有读取：…” when applicable.
The file chooser recognizes ZIP workbook bytes even when a filename has lost its extension;
workbook macros are never run.

The existing upload limit is 10 MiB. Before inflation, each ZIP part's declared size must fit
both the 30 MiB per-part and remaining 60 MiB total budgets. Streaming inflation counts actual
bytes and pauses/rejects immediately on overflow; limits do not count UTF-16 string length.
Oversize or corrupt compressed data returns “文件太大或格式异常，没有导入”. XML uses a linear
indexOf scanner and sticky attribute parsing, rejects unfinished markup with
“Excel 文件格式不完整”, and never resolves DTDs/entities. A per-part one-million-element cap
and maximum nesting depth of 128 bound tree allocation/recursion. Table lookups use own keys;
prototype property names are unrecognized values.

## Reading a job site

One generic reader drives every portal. A site's particulars live as a profile of CSS
selectors in `src/sources/adapters/portal-profiles.js`, and the reader turns a profile into a
snapshot script that runs inside that site's own window. LinkedIn has its own reader
because its card markup and pagination differ enough that selectors alone do not express
it. Its signed-in AI search page uses generated class names and puts no link on its list
cards; each card names its job id in a `componentkey` attribute, the link is built from that
id alone, and pages are reached through the address's `start` parameter, so reading needs
no clicks on the account.

The snapshot script returns job-card fields and page signals: a login form, a CAPTCHA, a
next page, the site's own no-results message. It never returns page HTML.

The reader reports three separate states:

- **authentication**: signed in, signed out, facing a challenge, or not required
- **extraction**: whether readable cards are present
- **coverage**: whether the scan reached a page the site confirmed as the last

## Deciding a scan is finished

A page is complete when three consecutive scroll rounds reach the end of the list and
reveal nothing new. A scan is complete only when a page reports no next page and the site
confirms the end. Any other stop (a page cap, a scroll cap, a login gate, a challenge, a
cancelled run) is recorded with its reason and a resume point, and the Excel export lists
it on a coverage sheet.

Continue searches unread tasks before later pages, including when opening an older saved
queue. A signed-in site that shows no results on a task's first page pauses that source
for the round; the interface asks the person to wait and continue later. When a previously
read task cannot read its saved continuation page while still signed in, that task ends
for the round and the next task runs. Its saved jobs remain, without claiming full coverage
or refreshing its search date. Unstarted tasks retain their own progress. Update restarts
from page one. Only authentication or verification problems prompt the person to sign in.

## Choosing an AI connection

The AI step can run on one of three kinds of connection, chosen in the settings:

- **Ollama** on this computer, the default: free and private, with quality that depends on
  the model installed.
- **An API key** for OpenAI, Anthropic, Google Gemini, DeepSeek, Alibaba Cloud, OpenRouter
  or any OpenAI-compatible service, LM Studio included.
- **A plan CLI**: Codex with a ChatGPT plan, or Claude Code with a Claude plan, already
  signed in on this computer.

Every connection is a client with one call, `complete()`, behind the same screening
provider, so switching connections changes cost and quality, never what the program does.
A preset holds what differs between services (address, parameter names, listings per call),
and model names are suggestions: the settings' test lists the models a key can use.
`src/ai/manager.js` holds the current choice and gives the rest of the program one provider
object that always acts for it, so switching needs no restart. A deployment can leave out
the plan CLIs (`allowPlanCli: false`) or seal keys with another key store (`aiCipher`).

The test makes no model call: it reads an API's model list, a CLI's sign-in status or
the local Ollama server, so checking a connection costs no tokens.

## Screening in batches

The program does every step that has a fixed answer, and the model is asked one thing:
which of these listings fit this resume, and why. For each task the program builds the
search query, runs the search through the source's job API, and collects the listings.
A vacancy found by several tasks, or posted again under a new link with the same title,
company and description, is one listing. A listing already in the job list keeps its
saved notes and is not judged again. A verdict already given for this resume by the same
model is reused for three weeks, so a later search pays only for new listings; after
switching models, the new model judges them afresh. The rest go to the model in batches,
one call per batch: up to 25 listings, 60 for Codex, 40 for Claude Code and 15 for a
local model. Codex adds about 24k tokens of its own instructions to every call, which a
larger batch spreads over more listings.

Each listing is one line: title, company, level, minimum years, up to six skills, and 220
characters starting where the description states its requirements, since most
descriptions open with the company. The resume is sent once per batch, with blank and
repeated lines removed, up to 4,000 characters. A longer resume is not cut at its end,
where skills and certificates usually are: `src/ai/resume-selection.js` chooses the lines
in order of section headings, everything under skills, competencies, languages,
certificates and licences, everything under education, the other lines that are not
description points (each entry's employer, role and dates), and then description points,
one from every entry before a second from any. A point the PDF wrapped onto the next line
travels whole. The chosen lines are sent in their original order. Headings are recognised
from common English and Chinese section names and short all-capital lines; a resume with
none is cut in its own order. Role suggestions see the same selection. The answer is JSON, constrained by a
schema where the service supports one: the refs to keep, each with reasons and gaps.
Thinking is turned off for this short judgement, or set to the lowest level where a model
cannot turn it off, since services bill thinking as output.

The reply cap leaves room for every listing in the batch to be kept with a long answer,
since a model is charged only for what it writes. An answer that still reaches the cap is
cut off and says nothing about the listings it did not reach, so the batch is asked again
in two halves; a half cut off again fails. The job page shows what each search did: how
many listings it found, how many were already saved or remembered, how many the model
judged and kept, and the ones it left out, so a wrong call can be found and the job added
by hand.

Every paid call goes through a usage ledger first. It reserves the call's worst case
(the prompt at three characters per token, or one per Chinese character, the reply cap,
and the instructions a CLI adds on its own) and settles to the real count when the reply
arrives, so a fault stops at a limit instead of after it. A reply without a usage count
keeps its reservation. A local model is not counted against the limits, but its calls and
tokens are shown. An out-of-credit or rejected-key answer stops AI calls until the user
resumes them; three failures in a row pause that connection for ten minutes; two bad
batches in a row end the run. Tasks the run could not finish stay queued, and the
verdicts it did reach are kept.

A busy or briefly failing service is tried again within the search: a rate limit or a
server error (HTTP 5xx) up to twice, a timeout once. Each wait doubles from one second,
with a random part so callers do not retry in step, and is never shorter than the wait the
service asks for in `Retry-After`; a service asking for more than 30 seconds is left for the
next search. Every try is reserved in the ledger like any call and counts toward the pause
after repeated failures, and a stop ends the waiting. An answer that is not usable JSON is
asked for again in two halves, as one cut off at the limit is.

A model can answer every call and still judge badly. Each search therefore counts, site by
site, how many listings the model judged and kept, and how many listings whose title
plainly names the role searched for it turned down. When those are five or more and a
fifth or more of such listings, the job page opens its AI summary on a warning and marks
them, so the person looks before trusting the list. In a real search a model that had gone
wrong dropped a third of such listings; working well, under a tenth.

### Rules before the model

Two fixed rules in `src/ai/rules.js` apply to every saved listing whenever the workspace is
shown, including listings no model has judged. They also settle listings before the model
sees them, on both the AI's own search and the readers' listings. A title with a senior word (Senior, Sr,
Manager, Head, Director, Principal, VP, Chief, Lead, but not Lead Generation) is left out
unless it also names an internship, traineeship or graduate post. Department, programme
office and recruiting phrases do not count as such a post: "Graduate Studies", "Graduate
Admissions", "Postgraduate …", "Student Affairs" and "Student Services"; graduate, campus,
early careers and intern(ship) followed by a staff title, a team or an office, also after a
recruiting word ("Graduate Recruitment Manager", "Campus Recruiter", "Internship
Coordinator"); or such a phrase after a staff title ("Head of Campus Recruitment",
"Manager, Graduate Recruitment"). "Campus Recruitment" on its own is the graduate hiring
round, like 校园招聘, and still counts ("SG Campus Recruitment - Data Analyst").
`src/domain/early-career.js` removes those phrases before the early-career words are
read; the application list uses the same check for its `early_title` points and its
graduate policy, so "HR Intern (Campus Recruitment)" is still an internship. A listing that states a
minimum of three or more years of experience is left out; reader cards state none, so this
rule applies to MyCareersFuture. They run after the known-job check and before the
remembered verdicts in the screening provider. Display checks also run on every workspace
response and are never saved: `ruledOut` is separate from the historical `aiDropped` and
`selectedBy` fields, so a changed rule takes effect at once without rewriting AI judgments.

With the experience rule on, the model is told to judge the field only and leave the years
to the rule; the years a listing asks for still appear among its gaps. Judging years as
well, the local model turned down most full-time posts asking for one or two years, which
the person had marked as worth seeing: on the eval it kept 12 of 18 such listings against
14, and 10 of 16 confirmed keeps against 12, while leaving out as many of the rest. In a
real search for full-time Data Analyst posts it kept 3 of 13 judged; field only, 12.

On the eval's listings from each resume's own searches, the two rules left out half the
listings labelled unsuitable and a quarter of all listings, so about a quarter fewer tokens
go to the model; they also left out two listings the person had confirmed as worth seeing,
both Data Analyst posts asking for three or four years. The position level was not made a
rule: the site labels some one-year posts Senior Executive. A listing a rule leaves out is
listed with the rule's reason beside the model's drops, and a reader's job is collapsed with
that reason rather than removed.

### Listings from site readers

The same screening judges what the site readers read (JobStreet, LinkedIn, Indeed,
eFinancialCareers and the rest), so a person MyCareersFuture skips still gets AI
screening. After a batch's readers and the AI's own search finish, `src/discovery.js`
merges cards by canonical URL, joining their task ids, then orders the listings for the
connection's `screen()`: all application-list candidates (including same-family entries)
in rank order, other titles naming selected roles in reading order, then unlisted
same-family candidates. A `not_named` title without a same-family spelling is saved but
not sent to AI; the search summary counts it as `notSent`. Excluded companies are also
not sent and are counted separately as `notSentExcluded`. A stopped connection counts
only eligible, previously unjudged URLs as `unjudged`, and previously judged URLs as `known`.
The listings from all tasks go together, so each call is full and the resume is sent as
few times as possible, and the call shares the search's usage allowance after the AI's
own search.

The model sees only the reader's result card, and nothing is fetched for it: title,
company, the site's field (JobStreet's classification) and the card's short text, up to
220 characters. LinkedIn's card label only repeats the title and is left out; Indeed and
eFinancialCareers show title and company only. The instructions are the screening's own,
but the model only names the cards it keeps, without reasons or gaps. In a real search for
Data Analyst internships, the local model asked to argue for each card it kept turned down
about one in four plainly fitting ones, such as data analyst internships at large
companies; asked only which to keep, it kept nine in ten. On the eval's listings shown as
cards it kept 92% of those it should keep against 80%, left out 50% of the rest against
63%, and answered four times as fast. Verdicts are remembered per answer form, so these
are never mixed with full ones. A job judged before keeps its verdict; one saved before
any AI was connected is judged once, the next time a reader finds it.

A card says less than a listing. In the screening eval, a model shown only title and
company kept 80% of the listings it should keep against 88% with the full listing, and
left out about as many of the rest. So a reader's job the model or a rule turns down is not
removed: it is marked `aiDropped`, with `dropReason` when a rule left it out, and the job
list keeps it collapsed until the person shows it or changes its status. One the model
keeps is marked as judged by it. Without a ready
connection, or after a stop or the usage limit, the jobs stay as the readers saved them
and can be judged on a later search if their titles name a selected role or a same-family
catalog spelling. The provider keeps this input order for its pending batches; prompts,
listing lines, batch sizes and answer formats are unchanged.

## The application list

The default view is a ranked application list, with all listings one click away. Titles
are compared against all selected roles using the catalog's spellings and field words,
with level words removed. No profession-specific matching clusters are used. Roles fall
back to the profile's titles, then to the task that found a listing. A catalog spelling in
the same family can fill unused places, at zero points and after every named-role candidate.
Aliases also supply field words. English titles are tokenized once and matched through
an n-gram index, with plural and spacing variants normalized; Chinese uses substrings
after eligible level suffixes are removed. A longer spelling from an unselected family
suppresses only the field-word occurrences it covers. Unknown roles borrow family and
keywords from the entry sharing the most non-generic field words (employer count breaks
ties), never its aliases for strong matching. Compiled matchers use sorted role-set keys;
title results are cached with those keys, with a 50,000-entry limit.

Rules and AI drops, review-needed and unavailable jobs, and excluded companies are outside
the list and its folded counts. Applied, interview, offer and rejected jobs remain in
status navigation. Saved jobs always come first and bypass these exclusions and all list
limits, even when there are more saved jobs than the chosen size.

For new and viewed jobs the first failing condition supplies the fold code:

| Code | Condition |
| --- | --- |
| `tracked_copy` | Same company and title as a saved, applied, interview, offer or rejected job |
| `not_named` | No selected role named and no same-family catalog spelling |
| `too_old` | More than 21 days old; unknown age stays eligible |
| `timing` | Stated start before availability, or an internship after graduation |
| `duplicate` | Same normalized company and title; the freshest survives |
| `full_time_before_graduation` | A non-internship before graduation that the chosen policy excludes |
| `company_cap` | More than the allowed number at a company, in score order |
| `beyond_size` | Remaining candidates beyond the chosen list size |

Publication age first uses `postedAt` or an explicit date in `postedText`; otherwise it uses
the lower bound of the site's relative date plus elapsed days since `postedTextAt` (legacy
fallback: `lastSeenAt`). Merging keeps the newest observed text and timestamp together,
regardless of description richness. Stated starts accept month ranges, seasons, intake years, quarters and
Chinese year/month forms, restricted to 2020–2039. Missing date preferences skip the
corresponding timing check. Year-only starts compare years, display no invented month,
and receive no `start_fits` points.

Named-role candidates score `start_fits` +3 for a start within two months of availability
(graduation for formal roles), `early_title` +2, `fresh` +2 within seven days or `recent` +1
within fourteen, `specific` +2 for a non-generic role or a complete own title/alias phrase, `several_roles` +1 for
at least two selected roles, and `preferred_company` +3. A one-field-word role is generic
when that word appears in at least five catalog families. Ties use newer publication age,
then reading order. Same-family candidates have only `same_family`, worth zero.

Defaults are 100 places, at most three per company, and `graduate_only` before graduation:
only internships and titles explicitly recruiting graduates (or stating a suitable start
or graduation year). `all` admits formal roles and `none` admits only internships during
this period. Sizes are 50/100/150/200; company caps are 0–5, with 0 unlimited. The company
cap first diversifies named candidates, then backfills capped named candidates in rank
order if there are spare places. Family-only candidates fill remaining places by the same
two-pass rule. Thus family-only jobs never displace named candidates, and enough eligible
candidates always fill the list. Company identities for
caps and duplicates remove common corporate/location suffixes; preference names instead
compare exact NFKC-normalized, case-insensitive text. A missing company uses its own
canonical URL (or id), so unrelated anonymous employers do not share a cap or duplicate key.

Up to 50 followed and 50 excluded companies can be set in preferences or toggled from a
job's details, without AI calls. Detail buttons send serialized incremental company actions
to `POST /api/workspaces/:id/company-preference`, which merges inside a workspace transaction
and remains available during a search without changing its search inputs. Following and
excluding a company are mutually exclusive. The profile form still replaces preferences
with PUT. Company/list settings do not make role suggestions stale or count as career input.
Excluded companies share the “show not passed” control;
tracked jobs stay visible. The first Excel sheets export the ranked lists and their points.
`shortlist`, `shortlistSummary` and `ruledOut` are presentation fields, recomputed by the
server and stripped on every save, including workspace PUTs.

The list ranks by the confirmed roles, so after a change of roles the saved jobs found with
the earlier ones mostly fold as `not_named`. `shortlistSummary.roleChange` reports it when
more than half of the jobs with a search record were found only with roles that are no
longer confirmed: how many were counted, how many are stale, how many roles are confirmed
and the three earlier roles with most jobs. A job's roles come from the task ids in
`foundWith`, through the role search history or the id itself; jobs imported from a file
or added by hand carry none and are not counted. The jobs page shows the note above the
list and links to the roles page; it never starts a search.

## Suggesting roles

The roles to search for come from the resume, in any field. With a ready connection, one
call (`src/ai/suggest-roles.js`) gives the model the compacted, redacted resume and the
person's stated wishes and asks for 8 to 10 plain early-career titles, best fit first, each
with a Chinese title and one supporting point. Titles are kept only when they can go into a
search as they are: short, plain text, each once. The call goes through the usage limits
like any other; a busy service is tried again and an unusable answer is asked for once more.
Role suggestions use higher reasoning effort (`high`) on Codex CLI, OpenAI API and OpenRouter, while screening keeps the lowest setting (`low` on Codex, `none` on those APIs); other connections keep their existing settings.

`src/domain/role-catalog.json` supplies about 390 roles across industries. The list comes
from job-title counts on the industry pages and searches of JobStreet, JobsDB, Indeed,
eFinancialCareers and MyCareersFuture. Titles are grouped, reviewed and ranked by the number
of employers posting them; mixed groups such as accounting and sales "Account Executive" are
assigned by the card's industry. Each role learns keywords from its own listings, favouring
specific skills and phrases over broad title words. Curated names and keywords supplement
those learned from the samples.
The list also includes manually curated ISCO-08 occupations common outside large job sites.

`src/domain/roles.js` matches this list to the resume. It fills the places the model leaves,
and is the whole answer when no connection is ready or the call fails, with the reason
shown. Keywords match as whole words, so "ai" does not match inside "email" or "api" inside
"capital", and a role needs real evidence: the resume names it or shows two distinct
keywords, or preferences, emphasized skills or posting samples support it. Overlapping
phrases and singular/plural variants count once: "social media" does not also count as
"social" and "media". Equal scores are ordered by employer count. A resume from a field the
list does not cover gets fewer suggestions, not unrelated ones. The person approves the
titles to search and can add their own.

After generation, “全选” toggles the page's checkboxes and “刷新未勾选” keeps checked
cards and fills the other slots with new roles, up to twelve. Refresh calls the AI again
with the suggestion history and all searched titles in `<already_suggested>`; the server filters both AI and
catalog candidates against normalized `roleSuggestionInfo.shown` before filling slots,
AI first. The catalog excludes seen titles before taking its first twelve matches.
`refreshRoleSuggestions` preserves kept details and marks replacements as `fresh` until
the next refresh or generation. Fewer new matches shorten the list; zero keeps the list
and offers an inline “从头再来” button. Checking or refreshing never approves roles.
Saving a resume or supplementary details marks suggestions stale; the next request,
even a refresh, regenerates and resets suggestion history, retaining all searched titles. Suggestion history holds at most 300 titles: reaching
the cap stops new additions until regeneration, rather than forgetting old titles and
repeating them. Loading placeholders retain unchecked card dimensions, checked cards stay
visible, and arrival/compaction animations obey reduced-motion settings.

## Search batches, updates and local freshness checks

Approval accepts at most 12 normalized titles, including custom and previously searched
roles. Search plans defensively use only the first 12 for old workspaces and return a
bilingual notice. The interface shows the limit. New batches merge into the same job list.

`roleSearchHistory` is keyed by normalized role title. Terminal reader progress and AI
task callbacks save first/last search timestamps and per-task results before the next task.
Each source holds its latest timestamp and the sum of the latest counts of its tasks
(work types may overlap); the role headline counts saved deduplicated vacancies across its
tasks. Failed attempts retain their outcome and count; unsupported or skipped tasks do not
claim a search. Searched titles survive suggestion-history resets and are sent to the AI
and excluded server-side from both generated and refreshed suggestions, including kept cards.

`POST /update-plan` selects the least recently searched 12 roles with title as a tie-break,
using current sites, markets and employment types. It only builds a plan; the explicit UI
click then uses the existing discovery/continuation flow. `PUT /update-settings` accepts
0, 3 or 7 days, default 3. Workspace reads compute overdue counts using strict elapsed days;
opening the app never starts discovery. The existing `scanSince` and 48-hour overlap remain.
Inspection found that adapters and screening-provider search do not consume those date
parameters; they revisit result pages. This implementation does not claim a source-side
new-only download. Known verdicts, including rejections, survive richer cards without AI calls.

Freshness checks on workspace load/save are pure functions of saved evidence. Valid source
`expiresAt` timestamps in the past mark Expired; date-only values wait through UTC-12's day,
and invalid or timezone-ambiguous values are ignored. A possibly removed job must have been
first seen more than 30 days ago, last seen more than 14 days ago, and absent from a later
complete read of its own task starting at the first page and ending at a confirmed last page.
Absence is recorded only for terminal reader scans, never date windows, partial scans,
resumed tails, unverified AI results or legacy coverage counters. A later observation clears
or supersedes absence. `lastSeenAt` only advances for observed jobs, so age alone is unsafe.
The UI collapses untracked New and Viewed jobs with either tag and offers expansion.
Saved/applied/interview/offer/rejected status or persistent `everTracked === true` protects
prior follow-up from collapsing; an automatic view or a timestamp alone does not.

Longer occupation names keep their context: "veterinary nurse" does not itself name a
human nurse, while a separate nursing job elsewhere in the resume still counts.

A mainland board indexes Chinese titles, so an approved English title is searched there with
the list's Chinese title or, for one the model suggested, the Chinese title it gave.

## Agent mode for a local model

Ollama also offers an agent mode, where the model runs its own searches. It uses far
more tokens and time than batched screening.

A model running in Ollama on this computer has no web access of its own. The Ollama
provider gives it tools instead. The program runs each search through a source's job
API and shows the model the results as numbered listings. The model can search again
with other keywords, read one listing's full description, and save listings by number
with notes on why they fit and what they lack.

MyCareersFuture's search results leave out the description and the minimum experience,
which the screening depends on, so the search tool also reads each listing's own record,
a few at a time. A vacancy posted several times under new links, with the same title,
company and description, is shown to the model once.

The model's instructions put the cost of missing a suitable job above the cost of
keeping an extra one: it leaves a listing out only when the work belongs to a different
field or asks for several more years of experience than the resume shows. A listing it
tries to save without any reason in the candidate's favour is refused, because the model
has already judged it unsuitable.

The model never supplies a job's facts. A saved job's title, company, location and link
are copied from the listing the API returned for that number. A number that appeared in
no search result is refused, so the model cannot invent a link or misquote a company.
Its notes become the job's match reasons and missing requirements, shown in the job's
details and in the Excel export under AI headings so they are not mistaken for the
listing's own text.

Each search task is one short session. It ends when the model finishes or runs out of
steps. It also ends after three steps in a row that find nothing new, or after two
replies without a tool call. Requests ask Ollama for a 16k-token context window: its
2k default silently drops the start of a longer prompt, which holds the instructions
and the resume. Temperature is zero and the seed is fixed. Each finished task is saved
at once, so the job list and progress line move during a long run and a pause keeps
what was already found. Loading the model can take minutes from a cold disk, so it
starts loading when the interface opens rather than when the search begins.

When the local model is chosen and its server is not answering at
Ollama's default address, the program starts the installed Ollama (the Windows tray app,
the macOS app, or `ollama serve`) detached, so it outlives Career Radar, and waits up to
30 seconds for it. A failed start is not retried for a minute. If the server still does
not answer, the AI tasks are recorded as `provider_search_failed` and stay queued for the
next search.

The provider searches only the sources it has a tool for, currently MyCareersFuture
(`AI_SEARCH_SOURCE_IDS`). A task on a source with neither a site reader nor such a tool is
recorded as `provider_source_unsupported` without asking the AI connection, so it never
waits in the queue for a connection that could not run it. The Ollama address must be on this computer because every request carries the
redacted resume.

Some sites take applications only from certain people. Each such rule sits in
`applicantRules` in `src/sources/catalog.js` with the site's own terms as evidence:
MyCareersFuture accepts only Singapore Citizens and Permanent Residents. The person's status
in Singapore is part of their preferences, and `applicantBlock` decides. A new search plan
leaves those sources out, and discovery drops any of their tasks still queued, recorded as
`applicant_not_eligible`, before a page read, a site search or a model call. A status not
given yet skips nothing; the interface asks for it before a Singapore search.

With `qwen3.5:9b` on an 8 GB laptop GPU, a search task takes 7 to 17 seconds once the
model is loaded; loading it the first time can take a few minutes.

## Isolation

Each source gets its own Electron session partition. A window opened for one source
cannot navigate off that source's domains, cannot see another source's cookies, and never
touches the user's ordinary browser. Disconnecting a source clears its partition.

The desktop shell exposes no Node to the renderer, runs it sandboxed and
context-isolated, and opens external links in the system browser.

## Distribution

electron-builder produces an NSIS installer and a portable executable for Windows x64,
with the application in an ASAR archive. The installer needs no administrator rights. The
build is unsigned, so Windows shows an unknown-publisher warning. Where data is stored is
described in [Security and privacy](../SECURITY.md).

Releases are published on the public `shyfox-01/career-radar` repository, and the installed
Windows app updates from there with electron-updater: it checks once at start-up, downloads a newer
installer in the background, verifies its SHA-512 against the release's `latest.yml` and
runs it when the app quits. The check sends a constant in place of electron-updater's
per-install ID. The portable executable cannot replace itself, so it never checks. An
installation made for all users needs administrator approval for each update.

The installer's `nsis.guid` is fixed so each new installer finds and replaces the previous
installation. The `appId` names the app to Windows for notifications.

For Apple silicon Macs (macOS 13 or later), electron-builder produces a DMG. It is signed
ad hoc rather than with an Apple certificate, so it runs, but Gatekeeper blocks each new
version until the user allows it once. It does not update itself: electron-updater uses
Electron's Squirrel.Mac on macOS, which accepts only apps signed with a Developer ID
certificate and downloads a zip rather than the DMG. [Contributing](../CONTRIBUTING.md)
lists what switching to a signed, self-updating Mac app takes.

The two systems differ in four places: the updater and the notification ID (Windows only);
the sign-in help, which is each site window's own menu on Windows and an item in the app's
menu bar on macOS, where windows have no menu of their own; and how Ollama is started,
from its Windows or macOS install locations.

## What the program does not do

- No hosted accounts, cloud database or telemetry. Cloud AI only when the user chooses an
  API key or plan connection.
- No CAPTCHA solving or getting around a sign-in.
- No applications, emails or recruiter messages.
- No background scheduler.

## Application helper

### Core

The application helper is an experimental feature, off by default. The switch is stored in
`features.json` in the data folder, apart from the career details, whose form replaces
them whole. `GET /api/features` and `PUT /api/features` (`{ "applyHelper": true }`) read and
set it. While it is off, every `/api/apply/*` route answers 409 `apply_disabled` without
reaching the runtime, the page hides every element marked `data-feature="apply-helper"`
(the 申请 view, its navigation entry, the queue buttons) and loads nothing for it, and the
`#/apply` address leads to the jobs page. Turning it off pauses the runner first; answers,
applications and login sessions stay on disk for when it is turned on again. A damaged
switch file reads as off and is replaced on the next save. The demo server always reports
it on.

The application helper prepares applications the person has chosen. Its pending list
collects questions the saved answer bank cannot settle. One answer can release several
waiting applications; declarations, consent and voluntary disclosures require a separate
decision in each application. A completed application becomes an approval item showing
the question count and all recorded answers. This core does not open websites, fill a
page, handle passwords or submit anything. The page layer below is separate from the
background runner described below. The “申请” view renders the pending work through
`public/apply-ui.js` and connects queueing, login and approval to explicit user actions.
The earlier `public/apply-todo.js` renderer remains only for the existing standalone page
fixtures; it is no longer loaded by the product's index page.

### Reuse allowlist (复用白名单)

Every common-question category declares `reuse`; missing or unrecognized categories mean
`never`. The absence of a sensitive keyword is **not** permission to reuse an answer.

| Policy | Categories and boundary |
| --- | --- |
| `global` | Applicant name parts, email, telephone, address parts, LinkedIn, languages, skills, education cells and completed graduation dates; records must have matching indices |
| `market` | Work pass, sponsorship, work authorization, citizenship and residency; SG, HK and CN are separate |
| `type` | Availability, notice period and expected graduation; a matching application type is required, with an optional market restriction |
| `never` | Everything else, including salary, recruitment source, position/requisition, motivations, other people's data and unknown questions |

Layers one and two fill only allowed categories or explicitly confirmed phrasings, and
only from confirmed facts with the required market, type and record. A legacy global fact
with no allowlisted meaning cannot bypass this rule. Employment records and certificates
are retained as distinct resume records but are outside the automatic allowlist in this
revision; storing a record does not grant permission to reuse it.

There are three different actions:

- **本次答案:** Unknown and `never` answers create per-field resolutions for the selected
  waiting application IDs, not reusable facts. Identical questions may share a card across
  applications; a company-specific or declaration item remains local. Two fields in the
  same application never share a card. The person can uncheck companies.
- **参考:** History lookup uses normalized question, type, options and section (including
  record identity). A later card shows the previous company and answer with “用这个”.
  This button submits a fresh answer for the selected applications. History is never an
  autofill candidate, even for another role at the same company.
- **以后都用这个:** An unchecked opt-in is offered only if there are no personal-decision,
  company-specific or third-party signals. `answerTodo` checks again before writing and
  rejects prohibited upgrades without mutating the bank. The explicit upgrade stores a
  confirmed phrasing and `global` or `market` reuse. Existing market/type policies cannot
  be widened by this checkbox.

`answerTodo` accepts `applicationIds`, `useReference` and `reuse: true`. The returned
`resolved` contains only selected members that pass their own constraints; `rejected`
identifies the overlong members and their `maxLength`. Their fields remain pending, with
no truncation. A withheld signature also prevents unchecked or rejected applications
from immediately consuming a newly saved reusable fact. Re-answering clears that hold
only for the newly selected applications.

Sensitive signals govern card separation and promotion eligibility, not default reuse.
They include simplified/traditional Chinese, legal and health variants, PDPA/PICS consent,
EEO/Equal Employment Opportunity headings, signing blocks and company-specific wording.
The page's `sectionType: voluntary|declaration|consent` takes effect directly. Professional
subjects such as medical devices or criminal-law experience are ordinary questions unless
the question also asserts a personal declaration/consent. “Preferences” is not “references”,
and permission to work is not consent to data processing.

### Runtime

`src/apply/runner.js` owns one serial application worker and a separate immediate pause
flag. Its injected driver supplies `load`, `read`, `fill`, `click`, `upload`, `currentUrl`,
`show`, `hide`, and `close`; Node tests substitute a synthetic driver. The Electron driver
also exposes window-liveness and navigation notifications. `createEntryResolver` accepts
direct employer/ATS pages and an injected LinkedIn resolver. LinkedIn uses the existing
source partition under the source-operation lock; a temporary sandboxed window reads
visible button text/aria-labels and captures external popups without opening them.
Easy Apply is blocked; MyCareersFuture, JobStreet and JobsDB require adapters.

Application windows use `persist:career-radar-apply-<24 hex SHA-256 characters of siteKey>`.
`siteKey` is the core hostname/ATS-tenant key. Windows have context isolation, sandboxing,
no Node integration, and background throttling disabled. They remain hidden while filling
and are shown for login, challenges or manual attention. Navigation and redirects admit
the entry hostname, known ATS/identity hosts and SAML/OAuth hosts reached from native user
input in the login window and confirmed by returning to the entry host. These hosts are
persisted by site key in the runtime bundle; merely showing a window cannot teach hosts.
Only main-frame redirects are subject to external navigation handling. Other HTTPS
destinations open externally at most once per application per explicit run; unsafe schemes
are blocked. Internal popups use separate windows and never replace the application document;
no popup is opened during submission. LinkedIn iframe URLs are not application entries. No browser identity
or fingerprint is changed. Login cookies remain in these partitions, never in application JSON.

The login queue deduplicates site keys, displays one window, and advances on a verified
`done` action or a completed page navigation. Successful login requires a negative
`loginRequired` reading plus fields/account evidence or a URL outside authentication.
Visible actionable CAPTCHA challenges, OTP, two-step verification and email confirmation
prevent automatic completion. Passive reCAPTCHA badges and invisible Turnstile markers do
not block filling or login completion. Active challenges become a separate “需要你完成验证”
todo with window/continue actions; continuing re-reads the challenge before resuming.
Passwords are never read or filled. Later/email-confirmation entries stay behind new sites;
a sole deferred entry stays closed. Account-created and session-valid flags are separate;
an expired session suspends the current application state instead of resetting progress.
Successful login reloads other applications' own windows on that site before continuing;
a window that cannot reload is closed (the application opens a new one when it is filled
next), and whatever that follow-up does, the signed-in site leaves the queue and the next
login window opens or the batch ends.
Withdrawing an unrelated application leaves the active login window alone; a shared login
survives until its last member leaves. This version leaves registration input to the person.
A login window that cannot be shown is closed and its site stays pending; when the person's
start opened no window this way, filling is released and the batch waits for start again.
The same holds when the person opens one site's card from a waiting batch: the batch goes
back to waiting for start, so no login window opens later by itself. Opened from a card
during a batch, a site whose window cannot be shown waits for the next preparation
(`deferred`, `window_unavailable`) and the batch goes on with the next site.

The fill loop normalizes fields while retaining locators only in memory, matches confirmed
facts and application-local decisions, writes one field at a time, then re-reads the whole
page. New dependent fields trigger another scan (four rounds maximum); navigation is
bounded to 30 pages per pass. Navigation lineage separates steps that share a URL. Each
entry/forward action is attempted once per page identity. The runner reads the result before
advancing that identity: an unchanged page stops with needs_adapter and a visible reason;
validation errors retain identity, appear in the application list and todo, and do not
duplicate answers or create a second-person field. Pressing Run does not repeat that click.
Unknown questions wait in the shared todo list while the worker moves to another application.
The runner preserves `answerTodo`'s bank, resolutions and replacement question atomically.
Declarations and voluntary disclosures consume only this application's explicit resolution.
Window loss restarts at the stable entry and replays verified answers. File upload verifies
SHA-256 immediately before `DOM.setFileInputFiles`, then verifies the returned filename
and bytes again before calling the core `recordResumeUpload`.
Optional non-resume file controls are skipped and recorded blank; required controls create
an upload todo naming the attachment. “我已上传，继续” re-reads a nonempty file value.
Replacement question membership is application-local, does not hide another application's
confirmation, and expires on withdrawal or when its source confirmation is no longer pending.

Review detection examines step, title and bounded visible main text for review, summary,
confirm, preview, verify, 确认, 核对, 预览 or 检查 (also submit/提交), or a page with no editable
controls and exactly one forward button. Such a page produces a question/answer/source/readback
summary and waits for approval; Continue, Next and Submit all require approval there.
Approval snapshots the answer set and resume hash. UI approval includes the displayed
summary digest, which must still match. The response reports each application's actual
state; a changed resume returns filling/resume_changed, not approved success.
Submission checks every observed field on the current navigation path against the approved
answer set, in addition to current-page values, and hashes the file again immediately before
the durable `submitting` intent. A reduced answer set cannot reduce the required evidence.
The generic driver requires approved fields on a form page to remain readable; a summary
already empty at approval can use complete approved readbacks from this navigation path.
Fields disappearing after approval still fail closed.
Missing evidence or changed answers returns to approval with the affected questions. A lost
approved window requires replay and fresh approval. Changing/removing an answer on a departed
page closes the driver and restarts at the entry, replaying pages in order. Shared-answer
changes revoke ready/approved applications and require refilling and approval again. Changed
resume bytes before approval or submit also restart at the entry for upload and fresh approval.
Only an approved application can execute a forward button on a review page.
Once submission begins, pause and quit wait for result classification. Positive confirmation
creates a receipt (URL, title, first 200 characters); explicit rejection returns to approval.
An ambiguous response, execution failure or restart from `submitting` freezes as
`submit_unknown`, with no automatic retry. Successful receipts call the existing transactional
`WorkspaceStore.updateJobStatus(..., 'applied')`; a failed ledger update remains marked
`jobStatusSynced: false` and retries that ledger update on the next Run without resubmitting.
Unexpected confirmation after an entry or Next click also freezes as submit_unknown with
“这一步可能已经提交，请去网站确认”. A person's submitted conclusion performs the same job-status
sync. File replacement fsyncs the temporary file before rename and its directory afterward
(directory fsync is best effort on Windows). A failed file flush never permits the submit click.
The Electron driver's existing `scriptTimeoutMs` bounds page execution even when a
submission navigation leaves `executeJavaScript` unresolved; it is retained unchanged.
The runner reads the explanation cache and passes `kind_guess` into both matching and
pending-list construction. A cached guess can only make the decision more cautious.

`createCareerRadarServer({applyController})` injects the desktop controller, which binds to
the server's workspace store and AI provider. The new routes are outside `/api/workspaces/`
and its search-configuration lock, but keep the desktop session-cookie check:

| Route | Payload / result |
| --- | --- |
| `GET /api/apply/state` | Applications, todo items, diagnostics, login queue, runtime, bank summary, resume filename/hash |
| `POST /api/apply/queue` | `{ids: [jobId], workspaceId}`; validates the entire batch, including company and HTTP URL, before any insert |
| `POST /api/apply/todo/:id` | Core `answerTodo` payload, including question/confirm/declaration/resume_review |
| `POST /api/apply/approve` | `{ids: [applicationId], digests?: {applicationId: digest}}`; all must currently be ready; returns per-ID approved/state/reason results |
| `POST /api/apply/explanations/retry` | Reset explanation backoff and schedule pending questions subject to the daily quota gate |
| `POST /api/apply/run`, `POST /api/apply/pause` | Start/resume or request a safe-point pause |
| `POST /api/apply/login/:siteKey` | `{action: 'open'|'done'|'later', reason?: 'email_confirmation'}` |
| `POST /api/apply/withdraw/:id` | Withdraw at a safe point, close the application's window |
| `GET /api/apply/answer-bank`, `PUT /api/apply/answer-bank` | Full bank; PUT upserts validated `{facts: [...]}` |
| `POST /api/apply/resume-file` | `{workspaceId}`; native file picker, hash, optional current-workspace resume-seed review |

Browser-mode methods return `desktop_required`. The runtime saves its bank, applications,
resume selection, login queue and replacement todo items together in `apply/runtime.json`
through the existing queued atomic JSON store. It does not migrate or read an older user's
answer bank. Page scripts, plans and locators are not logged or stored. The existing separate
core stores remain available for core consumers; the runtime bundle prevents half-saved
bank/application answers. The only AI input for resume seeding is the current workspace's
redacted preview, through the existing provider budget and confirmation-card protocol.

`npm run test:apply-runner` runs two complete synthetic Electron flows (confirmation and
explicit rejection) on an isolated profile under `agent-notes/model-choice/report-25-runs`.
It permits only its loopback fixture server and does not inspect the installed app's data.
The script intentionally does not top-level-await `app.whenReady()`. Node tests cover runtime
orchestration, HTTP routing and injected Electron boundaries; they do not establish live-site
compatibility. LinkedIn selectors, SSO redirects, ATS entry controls and confirmation text
require separate real-site verification.

The local answer bank stores a fact and its known phrasings. Each fact has a value type,
a confirmed value, a global or company scope, its source, confirmation date and history.
An optional common-question id connects it to the curated bilingual categories.
Each phrasing records whether its meaning is the same or inverted and can map visible
option labels to values. For example, a confirmed false value for needing sponsorship
becomes Yes when the question asks whether the person can work without sponsorship.
Company keys use the application list's normalization through a replaceable `normalizeOrg`
function. Linking a phrasing to a common question establishes its canonical direction,
including through imports and same-question confirmation. Layer two never fills a fact
whose direction is unverified. Confirmation cards display the answer in the shown phrasing's
direction; a new boolean phrasing composes that direction with the person's selection.

Every field and fact has a section category: applicant (default), emergency_contact,
referee (including reference), next_of_kin, family, education, employment or availability.
Facts fill only their own category and repeated-record index. Other people's sections
always ask and create only current-application answers. For applicant name/contact facts,
only the first occurrence of the corresponding meaning in an application can autofill.
The runner retains an observed-field ledger across pages, including repeated unknown
headings; an unchanged, already-read-back review rendering can retain its earlier identity.
Without explicit indices, repeated education/employment cells receive document-order
indices per label/category. The DOM reader and fill locator validation share this numbering.
Core callers without a page index can use `applicationFields`; a standalone unindexed
education/employment match asks. Applicant and availability categories are compatible only
for an explicitly recognized availability question, never a bare “Start date”.
Work permits, sponsorship, work rights and citizenship/residency facts also bind to the
job's SG, HK or CN market. Missing or different markets ask again.

An explicitly promoted money answer is stored as a currency code and monthly amount. An annual amount can
be normalized on entry; filling an annual field multiplies the monthly amount by twelve
and reports `converted`. The core never guesses a missing currency or period or converts
between currencies. Salary vocabulary (including compensation, pay, remuneration, package,
CTC and Chinese equivalents) always uses money values. Currency, period and scale come
only from the field's label, hint and placeholder, never its section heading. Supported
scales include k/thousand/千, 万, '000/’000, 000s/1000s/x1000 and 百元/hundreds.
The suffixes m/mil/million require a directly preceding number; p.m./per month//month/月
denote periods. Unsupported or ambiguous magnitude notation asks instead of assuming one.
Expected, current and previous salary have separate meanings; a salary with no explicit
qualifier is unknown and one-off. Unknown or conflicting units ask again;
the core never sends a structured money object directly to a page input. Completed and
expected graduation dates are different common questions. A current-studies heading selects
expected graduation; an ambiguous current-or-most-recent section asks. Past preference dates ask again
with “你上次填的日期已经过了”. Age thresholds use a birth date at filling time, while numeric
age and age-range disclosures remain voluntary; no static age is stored. Anchored age limits
include “at least 18”, “18 years or older” and “年满18周岁”; “年满N年” tenure questions are
not age questions. Under/below and Chinese age limits are recomputed from a confirmed date
of birth at filling time and never saved as static booleans. Notice-period
units and GPA scales cannot silently cross contexts.

A preference keeps at most three values, each with its last company,
job type and use date. Selection prefers the same company, then the same job type, then
the most recent use. The runner records a use only after verifying the field on the page.
References retain the company, field signature and dated answer. They never enter the
reusable matching pool. Voluntary disclosures follow the same reference-only rule. Company-related questions
(previous employment or applications, people working there, referrals, recruitment source
and questions naming the employer) and open answers are one-off, regardless of length.

Matching first compares normalized text (Unicode NFKC, case, punctuation and courtesy
words), preserving meaningful symbols, currency signs, numbers and decimal points. C, C++
and C# remain different; A-/A/A+ remain different; ≥/>= and ≤/<= forms preserve comparison direction.
It then compares curated phrasings and character edit similarity. The first two layers
can return `fill` only for confirmed, appropriately scoped facts. Similarity of at least
0.88 always returns `confirm`; two candidates less than 0.07 apart with different answers
also require confirmation. Open questions return `ask`. Declaration, consent and voluntary
questions return `user_only` before any answer lookup, with a signature-matched reference if
available. Classification is safety-first: only a recognized safe common category or a
person-confirmed phrasing can fill. Unrecognized open prompts are open; other unknowns ask.
Any declaration, legal/history, health, consent or voluntary-disclosure signal in the
question, section, consent field type or first-person checkbox label requires the person.
AI kind guesses can tighten this rule, never relax it. Narrow professional subjects such
as medical-device experience do not by themselves imply a personal health disclosure;
they cannot cancel another sensitive signal, including EEO wording. Password vocabulary
in an ordinary question is allowed. Actual password and credential-autocomplete controls
are rejected before their values are read.

An option must match visible text, an explicit option map or a curated alias. Ranked
preferences are considered only when the reader says the options are complete. Missing
options, excessive text length and conflicts with a website's prefilled value return a
confirmation request; nothing is truncated or silently overwritten. The value in a
successful result is already adjusted for polarity and the field's options. Confirming
a boolean synonym must include the direction shown to the person. AI output cannot
supply that confirmation. Choosing between duplicate facts excludes the losing
phrasing only in the current market/type/company scope; re-answering restores eligibility.
It never globally deletes the competing phrasing. Company-only synonym confirmation stores a scoped alias
on the live fact, retaining the displayed preference variant rather than freezing a copy.
Value conflicts resolve once for the application, or become a question requesting an
edited answer. They do not overwrite the global value or keep asking the identity question.

Pending questions group by normalized wording, field type and option signature, with
unique application ids and a waiting count. The key always includes section category,
as well as company, region and units where relevant. Different slots in a repeated education or
employment section stay separate, since they describe different records. A confirmation
also carries its candidate fact and answer; rejecting it turns it into a new question.
An answer returns a new bank and the affected application ids. Company-only answers
release only that company's applications; open prompts use company scope without a length
threshold. Explicit answers also return per-application field resolutions for the
runner, so an open answer or one-off declaration need not become an automatic answer.
Login items group by hostname, plus the tenant for Greenhouse, Lever, SuccessFactors and
Workday. Approval and declaration items remain specific to one application. A malformed
application or field is skipped with a diagnostic; it cannot remove unrelated pending items.
The runner persists resolutions against a signature including section and field constraints,
and must verify actual page values before recording success.

The answer bank starts from the app's current resume, not a job-search answer import.
`prepareResumeSeed()` sends only `workspace.resume.redactedPreview` to the selected AI
connection, using the same budget reservation, schema, tolerant parsing and single repair
request pattern as role suggestions. It extracts explicit names, every education and
employment/internship record, skills, languages and certificates. Local graduation and
availability preferences and Singapore residency supplement the proposed facts. A generic
pass does not establish a particular work permit or work rights.

One editable `resume_review` card appears first. Nothing extracted fills before the person
confirms the rows; confirmed rows retain their allowlist policy, sections and record indices,
with residency restricted to SG. Internship availability is type-restricted; date rows show
their application type in the review and can be edited. Resume names supply supported name
parts; a legal/identity-document name requires a separate one-click confirmation on first use.
Email, phone and address remain ordinary questions.
A changed SHA-256 or redacted text creates a new card containing only added, changed or
removed cells. Changed old facts are suspended pending review, and stale-card confirmation
is rejected. Reverting to the confirmed resume or preferences removes the stale card and
restores suspended confirmations. A separate source fingerprint reuses raw extraction when
only preferences change, without another AI call. Removed rows can be explicitly kept.
Past `graduationDate` preferences never become expected graduation or overwrite an ongoing
degree's extracted date. Confirmation returns the waiting applications that can now continue;
the runner saves the bank before resuming them.

The state table in `src/apply/application.js` describes the path from `queued` through
`resolving_entry`, `needs_login`, `filling` and `waiting_answers` to
`ready_for_approval`. Approval permits `approved` then `submitting`; success is
`submitted`. Every transition appends its time, old state, new state, reason and evidence.
Unsupported adapters, closed listings, direct-submit entries, application limits and
Easy Apply are explicit `blocked` reasons. `failed` and `withdrawn` are separate states.
An uncertain submission enters `submit_unknown`, with no retry transition. A verified
receipt can reconcile it to submitted; explicit confirmation of non-receipt can move it
to failed, without automatically retrying. A submit failure may resume only when there is
evidence that no submission occurred. Account creation and session validity are separate
progress fields, so expiry does not erase account creation. Approval and submission both
require a fresh resume SHA-256 from the runner. A changed hash clears approval and returns
the application to `filling`, preserving the old uploaded hash until `recordResumeUpload()`
records the verified replacement. Reapproval is blocked until that upload is recorded.

Question explanations use the selected AI connection's `explainQuestions()` capability.
Only a whitelist of question text, field type, visible options and a controlled section
category is sent, never answer values or resume content. Contact patterns, supported IDs,
embedded declaration names and optional caller-supplied private strings are redacted;
resume/profile pickers send only their option count. This is bounded pattern redaction,
not a claim to detect every possible personal entity. A batch of up to 50 questions makes one budgeted call, with one further
request allowed for malformed or truncated output. Each reply is settled against its
reservation. Explanations, option guidance, polarity notes and possible common-question
ids are advisory. An optional hint may create a same-question confirmation, but can never
produce a fill or relax deterministic classification. Output allowance grows with option
count; lists over 30 options need only a short explanation. Bad rows do not discard good
rows, and only missing rows are repaired. Null polarity notes and mixed-case kind guesses
are accepted. Cache hits precede client creation and remain available while AI is stopped.
A signature cache includes
question, type, options and section, and coalesces concurrent duplicate requests. No live
model evaluation is claimed by the synthetic client tests.

`answer-bank.json`, `applications.json` and `question-explanations.json` live under the
caller-supplied data root. Each store queues the whole read/change/atomic-replace operation,
including multiple store instances in one process. The next runtime must own these files
in a single process; this is not a cross-process lock. An update callback returning no valid
object throws before saving, preserving the prior file. Answers must be persisted before
applications resume. The legacy importer accepts an in-memory JSON object and returns
facts, reference records and skipped ids/reasons without reading a file. Only confirmed,
autofill-enabled, unsuperseded global facts and preferences are reusable; ambiguous legacy
values are skipped, and global legacy legal references remain quarantined without a
company match.

### Model layer and stopped applications

Each page goes up three layers, the next only when the one before cannot settle something:
the fixed rules, then the person's local model answering a numbered multiple-choice
question (`src/apply/choices.js`), then the person. The three questions are which control
starts the application (the page's visible controls, `listControls`), which answer-bank item
a field asks for (the `COMMON_QUESTIONS` ids, `user_only`, `none`), and which option means
exactly the saved answer (numbered options, 0 for none). The runner calls the model through
`chooser`; the desktop controller builds it on the AI connection's `chooseOne`, which answers
only when the chosen connection is a local model (a saved answer can be in the question),
with JSON output, temperature 0, a short timeout and one attempt. Any other connection, or
no model, skips the layer.

Every answer is checked in code before it is used. An entry must read as an application's
way in and never as sign-in, sharing, search, a cookie choice, LinkedIn, submit or
navigation, nor as an entry that sends a stored profile at once.

A model-chosen entry is never clicked. A click runs the page's own script, which can send the
application whatever the control's words say, so no caption check can make it safe. The page
function `controlLink` finds the chosen control and returns the address of the link it is
(or sits in): an http(s) `<a href>` that leads to another page, not a `#` fragment, the
page's own address, a `javascript:` link, a download, `mailto:` or `tel:`. The driver
(`openControl` in `src/desktop/apply-sessions.js`) then loads that address with a GET, like
the entry link (the site's redirects are followed, Workday's maintenance page is recognised),
but only when it is on the application's own site or a known application system by the entry
policy (`classify` says internal; a sign-in provider's host does not count). No page handler
runs. Anything else (a button, a `role=button` element, a label, a link without a usable
address, or one to an unexpected host) is not clicked: the application stops as `blocked`
with `entry_needs_person` (未找到申请入口，需手动投递), never as waiting for a
stronger model, which would meet the same rule. The caption checks below stay as a second
line; a direct-send pick stops as `direct_submit_entry`. Entries the rules know (Workday,
Lever, Greenhouse, Ashby and the other systems' Apply, Apply Manually, Autofill with Resume)
are still clicked by `clickEntry`.

What a click activates is checked, not only what it lands on: a label (even one with
`role=button`) activates its control, and a control inside a button activates the button.
`clickEntry` and `controlLink` refuse a control whose activation is a submit or image input
or any button that is not `type=button` (a button without a type is a submit button), and the
reader counts a rules Apply that activates one as `directSubmitEntry`.

Direct-send entries are defined once, in the page logic (`directSendCaption` in
`src/apply/page/platforms.js`, which also runs inside the page); the model layer's
`entryAllowed` imports it. A caption is folded first: NFKD with every combining mark dropped
(full-width letters and spaces become plain, "Eásy" becomes "easy"), every default-ignorable
or format character dropped (zero-width characters, soft hyphen, direction marks, variation
selectors, fillers; `cleanText` drops these everywhere), every dash or hyphen (`\p{Pd}`,
U+2010–2015, U+2212, U+FE58, U+FE63, U+FF0D) becomes "-", the traditional characters
鍵遞請應報徵簡歷馬極職該 become simplified, the space between two Chinese characters goes
("快速 申请" is 快速申请), spaces collapse and case is ignored. These markers count anywhere
in the caption, with up to three spaces or symbols between the English words ("Easy • Apply",
"One·Click"), so "Apply now with 1-click" and "一键投递简历" are direct too:

| Marker | Examples |
| --- | --- |
| `(1\|one\|single)` + `(click\|tap)` | 1-Click Apply, One click apply, Single-tap apply, Apply in just one click |
| `(easy\|easily\|quick\|quickly\|instant(ly)?\|express\|fast\|rapid)` + `appl(y\|ication)` | Easy Apply, Easy-Apply, Quick Application, Instantly apply, Easily apply, Rapid Apply |
| fast-track + application | Fast-track application |
| `apply (instantly\|quickly\|in seconds\|in one click\|with one click)` | Apply instantly, Apply in seconds |
| apply … with / using / use / via … profile / resume / cv, in either order | Apply now with your profile, Use my profile to apply |
| 一键, 秒投, 投 + 简历 | 一键申请, 一鍵申請, 一键投递简历, 投个简历 |
| 投递 anywhere | 投递简历, 立即投递, 我要投递 |
| (快速\|直接\|极速\|快捷\|便捷\|急速\|闪电\|火速) + (申请\|投递\|应聘\|报名\|应征) | 快速申请, 直接应聘, 快捷申请, 便捷申请 |
| (立即\|马上\|立刻\|我要\|即刻\|现在)(去) + (投递\|应聘\|报名\|应征) | 立即应聘, 我要应聘, 即刻应聘, 马上去应聘 |
| (单击\|一次点击) + (申请\|投递\|应聘 …); 用/使用 + 简历 + 申请 | 单击申请, 一次点击申请 |
| ワンクリック, 簡単応募, 원클릭, 간편지원 | ワンクリック応募, 원클릭 지원 |

Ordinary ways in stay allowed, and the rules' own ones stay `apply`: Apply, Apply now, Apply
for this job / position / role, Start (your) application, 申请, 立即申请, 申请职位, 我要申请,
申请该职位. 立即申请 and 我要申请 are the ordinary Chinese "Apply now"; only 立即/马上/立刻/我要
before 投递, 应聘, 报名 or 应征 count as direct. A 投递 caption that lists one's own
applications (我的投递, 投递记录, 已投递) is neither direct nor a way in.

A direct caption is classified `direct`, so the reader marks `directSubmitEntry` and the
application stops as `direct_submit_entry` (手动投递), not as waiting for a stronger model.
The reader also marks it when any visible way in (a rules entry, or a control whose words are
apply-like) sits on a page whose text carries a one-click hint, or is itself marked
`data-direct-submit` (any value but "false") or sits inside such a block. A control's other
names count for the direct test too: its aria-label, the text its aria-labelledby names, its
title and the words CSS draws before or after it. The page hint takes only claims that mean
nothing else: one-click / one tap, "apply instantly" or "with one click", "Easy Apply" or a
product name written as one word (EasyApply, Quick-Apply), 一键, 秒投, "immediately submit",
直接提交. Job descriptions use 投递, 直接投递, 直接申请, 快速申请, "quick application" and
"easy application process" for an ordinary application ("可直接投递简历至 hr@…"), so those
are not a hint. `controlLink` refuses a model-chosen control in the same cases (a marked
control or ancestor, or an apply-like caption on a hinted page), as well as submit controls,
review/submit steps and controls a sign-in dialog covers. A field
whose question is a declaration, consent or voluntary disclosure is
`user_only` whatever the model said, an open question is never filled from a fact, a
negated yes/no question and a wish answering a "current" question are refused. The item's
kind of answer must also fit the field: a free-text box takes a yes/no only when its
question is a yes/no question, and a status from a fixed list or a date only when its
question names that thing (one of the item's phrasings shares a topic word with it, or a
date word for a date); a single checkbox takes only a yes/no, a date field only a date, a
yes/no menu only a yes/no, and a menu without yes or no never takes a yes/no unless its
question is one. A short question ending in "?" counts as a yes/no question without an
auxiliary verb ("Willing to relocate?", "需要签证担保？") only when it is at most eight words
or twelve Chinese characters, names the item's topic (the yes/no words 愿意, 需要, 可以, 能否,
willing, required and the like are not a topic), and has no question word anywhere (what,
which, how, when, where, preferred, if, 什么, 哪, 多少, 多久, 多长, 几, 怎样, 何) and no word
for a kind of thing (type, class, level, 类型, 种类, 级别): "If willing to relocate, preferred
city?" and "需要的签证类型？" are not yes/no questions. An option is
never "Other" or a placeholder and must share a meaningful word with the answer (case and
diacritics ignored, generic words such as "university" left out), except the exact
"Country (+65)" form for a dialling code; a one-word option that names only part of a longer
answer is refused as broader. A refused or unreadable answer counts as "cannot decide"; no
answer within the timeout, and an HTTP error from Ollama (`local_model_failed`: out of
memory, a model still being pulled, a server fault), count as "model not answering"
(`model_unavailable`, parked with `modelState: "unavailable"` and asked again by 开始处理), and a
second one in the same application stops the layer for the rest of it. Unlike
the question explanations above, a checked model decision can produce a fill: as a hint the
matcher (`commonHint`, `pickOption`) then treats like its own meaning, with every other rule
unchanged, and the approval still comes before any submission.

Decisions are kept per application in `choices` (answer-bank ids and option words, keyed by
field and signature; an option by a hash of the saved value, never the value). A field
mapping confirmed by read-back, and the control that opened a form, go into
`choiceMemory` (system or host, step, normalized question, field type → id or control
words) and are used before the model next time.

Stuck means: no way into the application, a required field nobody could settle, a saved
answer without an option of the same meaning, or a forward click that left the page as it
was (or the same page twice). The application then waits (`waiting_answers`,
`needs_stronger_model`) on the page it reached, its window hidden and kept, with
`parked = {kind, questions, model, modelState}`; questions are field questions only. The
to-do list shows one `parked` card for all of them with 手动投递 and 查看窗口, and
the field questions stay on the list for the person. `aiChanged()` (called after the AI
settings are saved, and on load) sends every parked application whose recorded model differs
from the current one back to filling, from the open window when there is one, with its record
of clicked pages cleared so the new model gets its own try; a model choice that cannot be read
(null) is never a change; the same
model never re-queues what it could not settle, and 开始处理 retries only applications
stopped because the model could not be reached. While the person has 手动投递 open for an
application, nothing moves it back to filling (开始处理, a saved answer bank, a confirmed
resume, a to-do answer, a model change); a model change made meanwhile takes effect when
the person presses 没投，先关掉. 我已投递 checks that the application's state allows it
before the window is closed, and otherwise refuses with the window and card left as they
were. The first read in that window, like every other, never answers a cookie notice.

Each application keeps a step log of at most 80 entries `{at, name, page, layer, outcome,
kind, change, covered}` with fixed words only: the layer is `rules`, `model` or `person`, and
no value, page text or option text is ever written there.

### Drafted answers and templates

A question card the rules and the batch-1 choices leave open gets a draft, in three steps,
each checked in code (`src/apply/drafts.js`):

- **Identify** which question type it asks. The rules first: declarations, consents and
  voluntary self-identification (always the person's, never drafted), essays (not drafted in
  this version), the catalog's own wordings and the wordings of the person's confirmed types.
  Otherwise the local model chooses from the catalog (each type with its meaning) plus the
  person's own types, or proposes a new type with a short description in English and Chinese
  and an answer form. A pick the batch-1 field checks refuse is never used; the model's
  description then stands as a proposal.
- **Retrieve** the person's confirmed facts that bear on that type (`src/apply/retrieve.js`):
  a catalog type gets the facts its relation map names, a new type every confirmed fact. Only
  facts the person confirmed are sent, never the raw resume, and only to the local model. A
  work-rights fact (work pass, residency, sponsorship, right to work) is sent only for an
  application in its own market, and not for a question that names another place.
  While the catalog is under 300 types and the prompt fits the budget (min(6,000, the
  window − 1,024) tokens; Ollama's window is 16,384) everything is listed; past that the top
  25 types, or the top 20 facts, by word overlap. A catalog type's related facts are cut to
  the budget too, whole records at a time, the ones going on now first.
- **Draft** a one-line, form-free template answer: the rules when a fact answers the type as
  it is (picking the record by time words), else the model, citing the facts it used. The
  program checks the citation, the one line and that the answer stands on the facts (a yes
  or no on a fact about that very thing: a work-rights fact for work rights, a fact sharing
  a word with the question for the person's own types), and writes the evidence line (依据)
  itself from the cited facts. Then the template is fitted to this form: the text for a text
  box, a yes/no for a checkbox, a month or date, or exactly one of the page's options meaning
  the same (the very words, a year menu, else the model's numbered choice). An option is
  checked in code whoever picked it: never "Other", the answer's year, a month or season that
  takes in the answer's month ("Summer 2027" for June 2027, never "December 2027"), and no
  word the answer lacks ("Part-time student" is not "Full-time student").

A one-off field gets no draft at all: a referee's or emergency contact's details, one past
job or school among several, a repeated copy of a question, or a question about this company.

Drafting runs in the background (`src/apply/pending-drafts.js`): each poll of the to-do list
gets the drafts worked out so far and schedules missing ones, one at a time, never waiting
for the model, so filling other applications is not held up. Results are kept in memory
only, by the field's wording and options, the person's confirmed facts and their own types,
so the two-second poll asks the model nothing new; a result that could not reach the model
is tried again after a minute, and a change of model drops them all. A draft is never written
into the page, the saved application state, the step log or a parked record.

The card shows 建议答案 and 依据 with 用这个, which sends the draft exactly as typing it would;
the answer box is not filled in. 改一下再交 copies it into the box. Without a draft it says
why: 简历和答案库里没找到依据, 本机模型没开，没法拟答案, or that the person answers this kind
of question. A drafted card says what the answer would be kept as (这题问的是); for a type
the model proposed, in an editable box. "以后同类题都用这个" is offered only on a card with a
draft: the answer becomes the person's template for the type (`question-types.json` beside
the application state, `src/apply/question-types.js`), confirming a proposed type first with
its wording and the person's description, and for a catalog type the model identified, adding
that wording to the person's wordings for it. It is ticked to begin with only when the rules
recognised the wording. No template is kept for declarations, consents, voluntary
disclosures, money, referral, worked-here-before, a past job's dates, one-off fields or a
question worded against its type ("Can you work without sponsorship?"). A work-rights
template is kept per market, and a start date or notice period per kind of job. A template
records what it stood on: for a type that changes with time (a current job, studies going
on) every related fact and its record's status, else the facts it was drafted from; once those
change, the template is no longer used and the card drafts afresh.

On every later page, a question the rules leave open whose wording the rules tie to a type
with a template (a catalog wording, or one the person confirmed for that type) is answered
from it without a card, fitted to that form as above; the choice keeps the type id, a hash of
the template and any option words, never the template text. A yes/no template answers a
catalog wording that asks it the other way round flipped. A question only the model can tie
to a type gets a card with the template as its draft instead, and the person's 用这个 with
the box ticked teaches the rules that wording. Saving a template sends applications waiting
on questions back to filling, so it can answer them too.

### Memory

The helper keeps everything it remembers between applications in one store,
`apply/memory.json` (`src/apply/memory/`): a list of typed records (`fact`, `episode`,
`procedure`, `chunk`), each with its content, source, confirmation time, scope (global, a
company, a market, a kind of job, a site), validity dates, what replaced it, what it rests on,
a use count and a revision history that names the writer but keeps no old values.

- **Who writes what** is a fixed table (`WRITERS` in `records.js`): only the person writes
  facts about themselves, templates and question types; the program writes what it checked
  on a page (choices, form memory, accounts, episodes, resume chunks) and may keep its own
  bookkeeping on the person's facts (when one was last used, a confirmation held while a new
  resume waits for review) but never change a value or add one; the agent writes only its
  own notes (one per site, 600 characters) and proposes site know-how, which counts once the
  program sees the step succeed later in the same application. A status worked out from
  dates ("studying", "current") is refused as a saved value; such statuses are computed on the
  day (`time.js`), and an answer that holds only while studying carries `validUntil`.
- **Older files move in once, with nothing lost.** On first start the answer bank and the
  confirmed choices (from `runtime.json`) and `question-types.json` are copied whole into
  `memory-migration-backup-<time>.json` (never removed automatically), then become records
  whose content is the old object unchanged; site accounts and sign-in hosts become records
  too (no password anywhere). Views rebuild the old objects exactly (`views.js`), so batch-1
  code runs unchanged: the runner reads `data.bank` and `data.choiceMemory` from the views
  and hands each new object back, which becomes added, edited, removed or reordered records
  (an edit keeps the record id). Record ids come from the items' own keys, so moving the same
  data in twice gives the same store.
- **Mirrors.** In 0.12 `runtime.json` and `question-types.json` are still written, first, as
  mirrors, so an older version can be installed again. On start a mirror whose hash differs
  from the one the store recorded (an older version ran, or the app stopped between the two
  writes) is taken back in, keeping record ids. A `memory.json` from a newer version is left
  untouched and the helper works on the mirrors with a notice; a broken one is set aside
  (`memory.broken-<time>.json`) and rebuilt from the mirrors.
- **Finding records** (`query`): by kind, scope (global plus the company, market, kind of job
  and site asked about), not replaced, not put away and valid today, then ranked by shared
  words and cut to a count and a token budget. The ranker is a replaceable object, the seam
  for vector search later. How often a record was used plays no part in finding it; use
  counts (a record written into a page) decide only archiving: episodes, site know-how, agent
  notes, form memory and review statistics unused for 183 days are put away on start, never
  deleted. Facts about the person, and the kinds the mirrors are rebuilt from, are never put
  away.
- **An application's end** (ready for approval, blocked, withdrawn, submitted): an episode
  record with what it asked and where each answer came from (never a value), one more use for
  each saved answer it wrote, and its job description deleted.

**Job description as working memory** (`src/apply/job-context.js`): when an application is
queued, the saved job's description, requirements and skills are cut into sections by
heading (what the job does, what it asks for, the company, benefits, the rest; English and
Chinese headings; untitled paragraphs are "other"; at most 1,500 characters a section) and
kept in `apply/context/<hash of the application id>.json` for that application only. They
never enter `runtime.json` or long-term memory.

**Resume chunks** (`src/apply/resume-chunks.js`): when the person confirms the resume review,
the confirmed resume is cut into sections and, inside education and experience, one chunk per
school or job (an entry starts at a dated line, with the line naming the school or employer
before it). The heading table covers clinical, teaching, kitchen and arts resumes as well as
business and technology ones, in English and Chinese. A fixed check decides whether the
rules' split is used: two known sections or more, 80% of the text (contact lines aside) in
them, every school or job with a date, no chunk over 2,500 characters, and no heading kind
starting three times (a two-column page read across). Otherwise the local model is asked for
line numbers only; they must be in range, in order, without overlap, of a known kind and cover
90% of the lines, and the text is cut from the resume itself. A resume over 300 lines is not
sent (its rule sections are kept); if nothing works the whole resume is one chunk marked
uncertain. A PDF is read in column order first (`src/resume/layout.js`, with the pdf.js that
pdf-parse bundles): a page whose text starts form two clusters more than 15% of the width
apart, each with a quarter of the items, is read left column then right, and redacted the way
every resume is. Chunks of an earlier resume are put away.

**Drafts may cite them.** For a question outside the catalog (the person's own type or one
the model proposed), when the saved answers give nothing, or the checks refused what the
model made of them, the draft is asked again with the two resume chunks that share most words
with the question (`r1`, `r2`; contact chunks never) and, for a card one application waits
on, its two most related job sections (`j1`, `j2`, marked as about the job). The answer must
cite a resume line; its words, year and month, or numbers must be in the cited lines; never a
yes or no; and a question about now stands only on a line whose dates run to the present. The
card's 依据 reads 简历原文：<the school or employer>. Catalog types are not drafted from the text:
the resume review already read what they ask for. A drafted answer to the person's own type
must also cite a saved answer that shares a word with the question ("Full-time student" is
never an answer to one).

**Form memory** (`src/apply/form-memory.js`): after every field on a page was read back as
written, the program keeps, for that site and that form (its step and its fields' wording,
type and section, not values), what each field was filled from: a saved answer by its memory
id and kind, a card answer, or "typed in the window". When the same form comes up on the same
site, its plan is kept on the application (sources only) and `formPreview` shows each field
with the saved answer's value; only after `confirmFormPreview` with that very plan's digest
does a field the rules do not know get the saved answer's kind as its choice, and then it is
written and read back like any other. A form whose fields changed gets no plan.

### Budgets and tiers

The helper's own model calls (the agent) use two tiers, the agent model that drives each page
and a stronger model a page goes to once, and spend from wallets with lines the program
enforces.

- **Tiers** (`src/ai/tiers.js`, `applyTiers` in `ai-settings.json`): a floor (the agent model)
  and a ceiling (the stronger one), each a connection, a model and, for a plan, an effort. A
  floor that is not local needs a ceiling from the same wallet. Without a saved pair the
  defaults follow what is connected: with a Claude plan Haiku 5.5 low and Sonnet 5.5 low, with
  Codex GPT-6-Luna low and GPT-6.1-Sol low (the gpt-6.2 models do not exist for a ChatGPT
  account), whether or not a local model is installed; with only local models qwen3.5:9b
  (else llama3.1:8b) as both; an API key's chosen model. Measured in the agent-harness
  experiment (2026-11-22): Haiku low finished 32 of 32 applications with no wrong fill at about
  $0.0013 each; the local models filled wrong values the plan models did not. The ceiling runs
  a page only when the floor's session on it ended without finishing, never with the same
  model. A saved pair that no longer fits falls back to the defaults.
- **Personal facts** reach a plan or API model only when the person ticked "申请助手用会员模型
  时，可以看到你确认过的答案和简历片段" (`allowPlanFacts`, off by default); otherwise the agent
  does not run on that model (`ai_private_facts`) and the batch-1 layer and the person go on. Whatever is sent off this
  computer has e-mail addresses, phone numbers, ID numbers and the person's named contact
  values replaced by placeholders.
- **Wallets** (`src/ai/wallets.js`, `ai-wallets.json`): one per source of money or quota, not
  per model, so switching models inside one keeps what was used: `codex-plan` (points of the
  week), `claude-plan` (dollars, the CLI's own `total_cost_usd`), `api:<preset>` (tokens ×
  the prices in `src/ai/prices.js` or the settings; a model without a price counts 0.01 dollar
  a call and the card says so) and `local` (free, counted). Each has a daily allowance (Claude
  1 dollar, API 0.50 dollar; Codex by default what is left above the reserve shared over the
  days to the weekly reset, rounded down to half a point, or all of it when less than half a
  point is left, and fixed for the day until the weekly reset). Codex also
  has a reserve line (default 20%, so 80% used is the line); an API key may have a top-up
  amount and a requests-per-minute limit (default 30, a token bucket; "too many requests" is
  retried after the wait it names or 2, 4 and 8 seconds).
- **Codex's weekly reading** (`src/ai/codex-usage.js`) comes from Codex's own session logs:
  only `rollout-*.jsonl` files in the day folders of the last eight days under
  `$CODEX_HOME/sessions`, the last 256 KB of each, the newest `token_count` event, and from it
  only `rate_limits` (the window of a week or more is the week). `auth.json`, `config.toml`
  and the conversation are never read, and nothing under `~/.codex` is written. Because the
  helper's own `--ephemeral` calls may not reach those logs, the line is checked against the
  reading plus the calibrated estimate of every call since it (default 0.1 point a call,
  reserved at 1.5 times that); a newer reading replaces the estimates before it. With no
  reading the wallet uses a cautious 2 points a day and says the numbers are estimates.
- **Every call still goes through `budget.js`.** A call that names a wallet reserves there
  after the stop switch and the failure breaker; the search limits do not apply to it (the
  application's caps and the wallet's lines do), and its calls and tokens still count in
  today's totals. Settling hands the wallet the real tokens, cost or reading.
- **Pausing.** A call that would cross the daily allowance, the reserve line or a top-up, or
  a plan saying its allowance is used up, pauses that wallet: one desktop notification, every
  application on it stops before its next model call, and nothing falls back to another model
  on its own. The reserve line is checked first (a week at its line is a "reserve" pause, with
  its own banner, whatever today's share says) and counts the units of calls still in flight,
  so calls made at the same time stop at the line, not after it. An application whose floor
  is local but whose ceiling wallet is paused stops before the ceiling's session. The pause lifts by itself on a new day, after the weekly reset, or when the
  person raises the allowance or lowers the reserve; "仅用基础模型继续" (only with a local
  floor) keeps the pause and lets the floor go on without the ceiling for this run.
- **Per-application backstop** (`src/apply/agent/limits.js`, `applyLimits` in the settings):
  60 tool calls and 5 minutes of agent work for an application of up to 40 fields, raised in
  proportion for a longer one (the fields each page showed the agent), two sessions a page and a
  spending cap (dollars or points of the week), checked before each tool call and session. A
  Claude session reserves its whole fuse (`--max-budget-usd`), which is never more than the
  application or the wallet's day has left; a session cut off without a report keeps it. They are a fuse, not a way of
  steering the agent: there are no repeat, section or loop rules. A stop keeps the progress; the
  application waits as `budget_limit` or `wallet_paused` (an `agent_stop` card); "再给它一次机会"
  raises the caps by half once. The state holds counts, never a value.
- **Repeating sections and long forms.** read_page lists each Add control with its section, how
  many records of that kind the library holds and how many blocks the page shows; `add_entry`
  presses one (only a control that sends nothing: not a submit button, a form's default button
  or a link to another page) and lists the new fields. A page with Add controls is the agent's
  work before the rules press its forward button. `fill_many` does up to 25 fields in one call,
  each with its own tool's checks and read-back, and `leave_to_person` takes several fields (and
  clears a value the agent wrote there itself). `fill_section` hands one section to a helper
  session that sees only that section, with 30 tool calls of its own; it stays off
  (`agent.sectionHelper`) unless switched on.
- **Hard lines on every write** (`src/apply/agent/lines.js`, used by the tools and the rules):
  ID numbers and secrets (NRIC/FIN, passport and 证件号码, PINs, codes, passphrases, keys,
  security answers) are never typed, and no NRIC- or 身份证-shaped value goes into any field; a
  field of an e-signature block, and consents and a relatives question in wordings the question
  kinds do not list, are the person's; a referee's fields never take the person's own name or
  contact details; a phone box next to its own country-code control (or one that asks for
  digits only) takes the local number, and waits while the control shows another code.
- **Writing into the window.** A value is read back again a moment after it is written; a site
  that cleared it (a date box that takes only its own format, a search box that keeps only a
  picked suggestion) is reported to the agent with the page's message, and to the rules as a
  field for the person in the window, never as a stuck application. A search menu's offered
  words come back to the agent, which may pick one by its words. While the program writes, the
  window lets nothing post (a menu that sends its form on change, a box that posts as it is
  typed in), and a hidden window never posts a form as a page load.
- **Calling a model** (`src/apply/agent/models.js`, `manager.agentModels()`): `session({ tier,
  tools, ... })` runs one agent session on a page: the privacy gate, the caps, a reservation in
  `budget.js` with the wallet, the session, and the settlement to what it really used (Claude's
  `total_cost_usd`, Codex's tokens and rate limits). `ask()` is one answer (the page-state
  question). A full plan pauses only that wallet.
- **Routes**: `GET /api/ai/wallet-status` (the ring and its card: the wallet shown is the
  ceiling's, today's allowance and use, the weekly reading, calls and units per tier, the
  last eight applications, escalations, "about N more at this model" after three
  applications on it, and what the local model saved when the ceiling has a price),
  `GET`/`PUT /api/ai/tiers` (tiers, caps, wallet settings and prices, all checked before any
  is saved) and `POST /api/ai/wallets/:id/resume` (`mode`: `resume` or `floor_only`).

### Agent

The agent (`src/apply/agent/`) drives each page and judges every field itself, boundaries
included; the program's rules, templates, option fitting, library and site know-how are tools
it calls, and the hard lines are in the architecture, not in rules around the agent. The rules'
fast path still fills what it can before and after the agent (and the agent sees it, and may
correct it); the agent decides the rest.

- **Harness**: one session per page. A plan model runs in its own CLI with only the app's MCP
  server: `claude -p --mcp-config --strict-mcp-config --tools ""` with only `mcp__career__*`
  allowed and a per-session `--max-budget-usd` fuse, or `codex exec` with the server as
  `mcp_servers.career` and shell, apps, plugins and web search off (`src/ai/clients/cli.js`
  `agentSession`). The MCP server (`mcp-server.js`, stdio, Node built-ins only, copied next to
  each session and run by the app's own runtime in Node mode) holds no logic: it forwards
  `tools/list` and `tools/call` to the tool host (`host.js`) on 127.0.0.1 inside the app, under
  a random session id given only to it. The local model runs Ollama's native tool calling in
  this process (`ollama-session.js`); a call it writes as text is run like a real one, only for
  tools that exist (`text-calls.js`).
- **Tools** (`tools.js`): `read_page` (fields with number, type, state and visible options,
  open search menus included; buttons; errors), `query_memory` (the library: confirmed facts
  with each school's and job's dates and whether it is current, answers the person approved
  for this company, templates; says plainly when nothing matches; contact values are "saved and
  hidden; fill writes it"), `get_resume`, `get_job`, `fill(field, ref)`, `choose(field, option,
  ref?, basis?)` (any visible option, "Other" included), `write_text(field, text, basis)`,
  `propose_answer`, `leave_to_person`, `open_entry` (entry pages), `next`, `finish`. Every
  refusal says why and what to do instead and never stops the application.
- **Checks inside fill and choose** (`checks.js`, refuse with a reason): the kind of answer
  fits the field (`fieldAllowed`); links only into link fields, address facts only into address
  or postal fields, a postal field only a postal code, e-mail and phone only where asked (a
  country-code field is a phone field), list facts only where the question names them, no plain
  fact for a preference question; a "current" question only the record with no end date. Option
  fitting (`fitOptionAllowed`) accepts a name with its initials in brackets and a month inside a
  month range.
- **Hard lines**: no tool sends an application and none presses anything but the page's single
  forward button (the rules press it) or an entry link the GET-link policy allows (opened by
  loading its address, never clicked; the result says what really happened, for example a
  next page on a system the program cannot fill). Password fields are never written.
  Declarations, consents (including permission to record or transcribe interviews, however
  worded), voluntary and sensitive questions are the person's: the agent should leave them, the
  tools refuse those the program recognises, and the review list marks any such row the agent
  touched red. Contact values never reach a plan model (masked in the tools, cut out of every
  result). The backstop caps and wallets above.
- **The library rule**: the library holds only what the person approved. `fill` and `choose`
  with a library id write that value (source "agent": the person's own). Text the agent writes
  itself (`write_text`, a `choose` without a library id, a library answer adapted to this company
  and question) goes on the page and into `app.agentFills` with its basis; the review list shows
  it marked "助手自己写的" with its basis, the application cannot be approved while it waits, and
  only the person's approval in the list puts it in the library, as this company's answer
  (`putReference`). `propose_answer` drafts go to the review list only.
- **Kept**: `app.agent` holds the backstop's counts and the sessions per page (hashed);
  `app.agentWork` which fields the agent handled, left or proposed. A field the agent passed
  over is the person's (red "留给你" when nothing is suggested), never a "needs a stronger model"
  park. Suggestions live in memory only.
- **Switch**: the agent runs only when the person turns it on in 额度设置 (`applyAgent`, off by
  default, or `CAREER_RADAR_APPLY_AGENT=1`); the review list follows it. Without it the batch-1
  model layer answers as before.
- **Measuring**: `scripts/measure-apply-agent.mjs` runs the agent through this path on the saved
  pages and synthetic forms, in a temporary data folder, with the plan wallet's allowance as the
  run's spending limit.

Register or sign in (`account-route.js`, `page-state.js`): a site with no record on this
computer is registered with; a record (or a site saying the e-mail is already registered)
means a sign-in; an e-mail-first page is followed; sign-in-with-LinkedIn pages are the
person's. The page is named by rules from yes/no signals (`pageSignals().account`: password
boxes, a confirm box, a create-account heading, sign-in-with buttons); a model may pick only
a fixed label, which the page's own signals must bear out. In the login window the program
opens a "create account" link by loading it, fills the e-mail and name of a sign-up or
e-mail-first form from confirmed answers, and says what to do next; the person types the
password and presses the site's button. A sign-in seen writes `procedure/account` (how the
account came about, no password, no e-mail value).

Login and filling run side by side (A-19): while a login batch runs, only applications to the
sites still waiting for a sign-in are held, new applications are resolved too, and each
application gives the command queue back after every page.

### Page layer

`src/apply/page/form-script.js` exports standalone `readApplicationPage(options)`,
`fillApplicationPage(plan, options)` and `clickNavigation(kind, expectedText)` functions.
Send them through `pageCall(fn, ...args)` from `page-call.js`. Arguments are JSON values;
no Node objects, module bindings or handles enter the website's window. At module import,
the wrapper embeds the source-controlled pure factory in `platforms.js` and the DOM factory
in `dom-runtime.js` inside each exported function. There is no build step or page-side eval.
Node tests exercise the same pure factory and compile and invoke the serialized functions
in fresh VM contexts containing only `document` and `window` plus JavaScript built-ins.

Reading returns URL, title, detected platform, support status, visible step text, fields,
navigation candidates, entry buttons, validation errors and blockers. Generic, Greenhouse
and Lever forms are supported; Workday, Oracle, SuccessFactors, Taleo and LinkedIn are
identified but not filled. Hostnames use domain boundaries; a known form action or an
accessible embedded ATS document can identify a platform on an employer's generic host.
This is structural support validated by synthetic fixtures, not live-site certification.
Greenhouse support includes embedded forms, React Select labels and option lists, remote
location searches, resume inputs, EEO voluntary sections and certification checkboxes.
Lever uses the ordinary single-page field reader, including resume and additional information.

Fields follow `normalizeField` with an extra JSON `locator`. A locator prefers a unique id,
then unique name, then a label with a captured structural path. Its ordered `scope` records
frame and open-shadow transitions; `framePath` is a convenient subset. Frame URLs and field
question, type and section context are rechecked before writing. Duplicate targets fail
closed. Repeated education/employment records use explicit `data-repeat-index` first,
then recognized DOM section blocks in document order. Within a single unindexed section,
repeated labels receive successive indices. Read and fill share this inference; duplicate
explicit indices are treated conservatively by the core. Inferred indices describe the
current page order; they are not proof of a persistent record identity across arbitrary
DOM rearrangements. The runtime reads the page again before filling.
`normalizeField` deliberately strips locators: the runner must retain a separate map from
field key to locator. Page-observed `prefilled` never means that the person approved a value.

Reading never opens a menu (the checklist's `readMenuOptions` is a separate call that opens a
site-drawn menu once to read its choices and closes it). Options use visible labels, with closed or virtual/remote
combobox menus always marked `optionsComplete: false`. Native select and radio options are
enumerated. Combobox readback uses committed selected labels rather than search text; an
unrecognized selected-value structure cannot produce a successful fill. Individual
checkboxes accept only actual booleans; multi-selects accept exact label arrays. A plan item
is `{locator, type, value|option|options|checked}`; optional `question` adds a second check,
while `locator.question` always carries the captured question. Native setters dispatch
input/change/blur; successful or attempted interactions settle for 60–150 ms before fresh
readback. Combobox interaction waits for exact visible matches with bounded time and virtual
scrolls, never presses Enter, and rejects ambiguity. File inputs return `needs_upload`;
uploading and verifying the file's hash belong to the runner.

The read response has booleans for login, CAPTCHA, closed jobs, direct-submit entries and
application limits, plus inaccessible iframe and observed closed-shadow counts. Password
and verification controls are excluded before value access. Scripts do not return HTML,
cookies, storage or exception text. Same-origin frames and open shadow roots are traversed;
cross-origin/sandboxed frames are counted, not bypassed. An optional standalone
`installShadowObserver()` wraps `attachShadow` in the main world and counts newly created
closed roots without retaining or reading them. It must be installed before site scripts in
each document by the future runtime. Already-created closed roots are undetectable with
ordinary page JavaScript: `shadowObservation.coverage` is `unavailable` or
`since_install_only`, and `complete` is always false. Zero observed roots is not proof of
zero closed roots; the count is creations observed during that document's lifetime.

Filling never clicks navigation. Navigation reports `{ambiguous, buttons}` separately for
next/review/submit, including disabled candidates. `clickNavigation` allows only next or
submit, requires exactly one visible candidate and an exact expected caption, and rejects
blockers and known inaccessible content. Apply, manual, LinkedIn and resume-autofill entry
buttons are reported without clicking. Plain Apply is never promoted to Next; submit-type
Apply, a direct-send caption, a `data-direct-submit` mark and a page's one-click hint next to
any way in mark `directSubmitEntry`. Arbitrary JavaScript click
handlers cannot be proven harmless from text alone; entering such pages remains a runtime
decision. Returned before/after URL and step describe only an observed click, never a
submission receipt. A full navigation may destroy the call context; the runner must await
load, read again and reconcile results without retrying an uncertain submission.

`test/fixtures/apply/` contains invented HTML/vanilla-JS forms: basic inputs and errors,
dependent multistep questions, a controlled input, virtual React-Select-shaped menus,
delayed location search, Greenhouse iframe, Lever form, EEO/consent/certification, credential
and CAPTCHA walls, closed/limited/direct application entries, open/nested/closed shadow
roots and locator ambiguities. No page was copied from a website. `npm run test:pages`
runs `scripts/test-apply-pages.mjs` with Electron in a hidden isolated window. It serves
only these fixtures on an ephemeral loopback port, blocks external requests, uses a fresh
project-local E-drive test profile, prints per-case results and exits nonzero on failure.
It is separate from `npm run check` and must be run on the user's machine; the implementation
sandbox cannot launch Electron. The desktop runtime connects these helpers to the session
adapter; the Applications view uses the runtime routes described above.

## 申请界面 / Applications view

`#/apply` follows Search and follow-up in the sidebar. Its count is the number of pending
items. `public/apply-ui.js` receives the existing `h`, `request`, `toast` and hash navigation
helpers from `app.js`; it does not use HTML strings. `public/apply-view.js` contains pure
Chinese status/reason/source labels, card ordering, fact grouping and approval selection.
The page uses the existing card, button, connection-state and source-item surfaces and CSS
variables. Controls and labels wrap rather than truncate at narrow widths.

The header offers start/pause and a verified resume filename. Pending work is ordered as
resume review, login, ordinary questions, same-question confirmation, declarations and
submission approvals. Declaration questions are grouped into one card per application.
Reference answers populate an input without submitting. Ordinary answers explicitly carry
the selected application IDs; promotion is shown only when `canReuse` permits it. Declaration
references remain read-only. Confirm cards use the server's already converted answer direction.
Individual and batch approval both use the existing browser confirmation dialog before POST.

The application list shows Chinese state and reason labels, progress, window/withdraw actions,
and manual result recording for frozen submissions. The answer bank groups editable facts by
category using each common category's Chinese label (otherwise its original question). Each
fact occupies two rows: label/value/edit/delete, then scope/last-use/expandable phrasing count.
Waiting statuses use a dedicated yellow style; blocked/failed use red without changing source
connection colors. Declaration/consent history is read-only and
one-time answers are not shown. `PUT answer-bank` accepts partial `facts` updates and optional
`deleteIds`, retaining reference history. `POST window/:id` shows an existing live window;
it never replays a lost window's entry. `POST outcome/:id` accepts a boolean `submitted` only
for a frozen unknown submission, records a timestamped user conclusion, changes the ledger
to submitted/failed, and does not call the driver or retry. This is user evidence, not a
website receipt; it does not claim automatic verification. A submitted conclusion also updates
the separate job ledger, retaining a retry marker if that write fails.

State is fetched once for initial sidebar/job membership, then every two seconds only while
the Applications view and browser tab are visible. Requests do not overlap. Card nodes retain
drafts, company selections and keyboard focus when only runtime/explanation data changes;
changed field/member contracts rebuild their card. `desktop_required` is rendered as
“申请助手需要在桌面版里使用” and does not break the other views.

`src/apply/pending-explanations.js` coalesces unexplained question/declaration fields into
at most 50 unique questions per provider call. The provider keeps the existing persistent
explanation cache and budget gate. A poll does not wait for AI; successful explanations come
back with the cards. Missing/unavailable AI produces an unobtrusive Chinese placeholder and
does not prevent answering. Model calls run outside both runner serial operations and cache
locks: snapshot pending inputs, release the lock, call the model, then merge under a short
lock. Resume preparation follows the same pattern, rejects stale snapshots, and returns
from file selection immediately with a pending/unavailable status. Even a model that never
returns cannot hold answers, approval, withdrawal, state reads or shutdown.
The same batch backs off by 1, 5 and 30 minutes; after the third failed attempt automatic
retry stops (the 30-minute timestamp remains metadata, not a fourth automatic call). New
questions or “重新生成说明” beside an unavailable explanation reset the failure stop. There
is one in-flight batch. If less than one quarter of a daily metered call or token quota
remains, explanation calls pause before creating the client and display “今天的 AI 额度留给筛选职位，说明稍后生成”.
Manual retry rechecks quota; the quota pause resets on the next local calendar day.
Scheduling happens when state is read, not in a separate service.

`CAREER_RADAR_APPLY_DEMO=1 npm start` selects a separate early HTTP branch before creating a
workspace store or AI manager. All application examples, job previews and AI-status responses
are synthetic. Operations mutate only this server's memory; other APIs cannot reach real
data or launch AI. Restart resets the demonstration. Open `http://127.0.0.1:4317/#/apply`.
`scripts/test-apply-ui.mjs` is an optional hidden Electron preview check with isolated local
profile, external requests blocked, screenshots and overflow assertions at 760/1024/1440.
Offline interactions run in `test/ui-review18.test.js`; pure functions, scheduler and demo
HTTP isolation are covered in `test/apply-view.test.js`.

### Review list, usage ring and 额度设置 (2a)

With the agent on, each application waiting on the person gets one checklist (`review` item,
`src/apply/review-list.js`, drawn by `public/review-list.js`) holding every open item of it:
its questions, drafts, declarations, and the rows only the window or the site can settle
(`app.handItems`: an upload, a field the program cannot set, a menu whose choices could not be
read, a site error after Next, a value the site rewrote). Everything a page needs from the
person is listed at once; the cards they stand for stay only while some application waiting on
them has no list (`coveredCards`). Red rows need the person (no basis, a sensitive question, a
declaration/consent/voluntary disclosure, a window field, a site error); yellow ones a look (the
agent's own text or ticks, an answer the library kept, a value the site rewrote, first wording,
model-identified, escalated, changed from last time, often edited). Each row shows one status
word (待填, 待确认, 需修改, 已填, 已确认) and at most two short tags, never codes or English
evidence; filled rows fold into one count ("已填 N 项"). The top of the 申请 page says
"N 份申请待办，共 M 项" with 开始补填 (G), which walks every open row of every list.

Decisions: a draft is accepted only by its own 用这个 (decision 6: there is no confirm-all); the
bottom button 保存并继续 (Ctrl+Enter) sends only what the person decided, as one
`POST /api/apply/review/:id` with the list's digest. Up to nine options are numbered choices
(1–9). The same question in several applications is answered once, ticked per application
(`applicationIds`). Whether an answer is kept follows `saveKind` (`question-kinds.js`) and is
said on the row as it is done (decision 2): `library` answers are kept as a fact that never fills
by itself and come back yellow next time; `sensitive` ones are kept as a reference and come back
red with the last answer; declarations and consents are never kept (`putReference` drops them);
company, job and open questions stay with the application. Age is a fact, not a declaration.
Changing a library value in the preview asks 只改这份 / 同时更新答案库.

去填写 (W, `POST /api/apply/hand/:id`) shows that application's window, the one hand-fill
window (any other shown for this is hidden), scrolled to the field with a frame and a one-line
bar (`markField`); the runner reads the field every second, and a value still there two
seconds later with no site error about it ticks the row off by itself (decision 3), with
撤销 for five seconds (`POST /api/apply/undo-hand/:id`); an undone value is not ticked again.
A site error that goes away, or a page that moves on, ticks its row the same way. Only a field
the program cannot read offers 已填好. With nothing left in the window it is hidden again, and
once nothing in the list is open and the undo time has passed the application goes on by
itself. A site error is said in one plain line (`site-errors.js`) with the fix the rules can
propose (a date in the site's form, digits only); 用这个 writes it and presses Next once more. A
rewritten value shows written → site's with 用网站的. Menus the site draws itself are opened
once to read their choices (`readMenuOptions`, closed again with nothing chosen); one with no
readable choice is a window row, never a dead end. Nothing is approvable while any row is open:
the approval card is held back and `approve` refuses (must-fix 2). When the agent could not run,
the list and the paused card say the real reason (`agentErrorText`), never "waiting for a
stronger model". The runner's `confirmReview` can never approve or send. Each confirm adds to
`procedure/review_stats` per kind of question (shown, edited; no values): three or more shown
with 20% edited adds "often edited", ten shown and never edited drops the first-wording and
model-identified yellows; red never moves.

Windows: pages the program uses itself (reading, filling, entry, read-back, search) stay
hidden; a window is shown only for a sign-in, a verification or the person's own 去填写 /
查看窗口, and a site popup opens visible only while the person works in its window. Site
readers follow the same rule: a search or connection check reads in a window created hidden,
which comes up only when the site asks for a sign-in; the person's own 连接 / 打开 shows it, and a
load failure in a hidden window is recorded without a dialog. Shown, a window is reused for the
next field or sign-in and hidden again when the person is done (its popups with it). Test,
measuring and collection scripts pass `hidden: true` to `createElectronApplySessions` and
`createElectronSourceSessionController`, and the Electron checks fail if any window is shown.

The top bar's AI chip becomes a 20 px ring while the helper is on and a wallet status is
available (`public/usage-ring.js`, `GET /api/ai/wallet-status` every 10 seconds and when the
card opens): the arc is today's share left (accent above 30%, warning at or below, a thin
danger ring with a pause mark when paused, full and green-grey for local only). Hovering or
clicking opens the existing popover with a plain sentence first, then the ceiling's "about N
more", each tier's calls and cost, the last eight applications as bars, escalations, the
local model's saving, and 看数字 (Codex weekly reading and line, today's allowance and use,
tokens). While a wallet is paused the 申请 page shows a banner with 调整暂停线 / 提高今日额度
(opens 额度设置) and, for a local floor, 仅用基础模型继续. 额度设置 (`public/budget-settings.js`,
on the AI page) edits the floor and ceiling (the same-source rule is checked before saving),
each wallet's daily allowance and the Codex reserve, and the plan-facts opt-in; a save sends
only the numbers that changed. The new parts use only `:root` colour tokens and have dark
values under `:root[data-theme="dark"]`; the app as a whole stays light in 2a.
`test/apply-review-list.test.js`, `test/apply-review-ui.test.js`, `test/usage-ring.test.js` and
`test/budget-settings.test.js` cover these offline; `scripts/test-apply-ui.mjs` checks their
layout at 760/1024/1440 in both colour schemes, the keyboard, the pause banner and 额度设置.
