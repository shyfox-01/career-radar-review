> **Reviewing the code?** Start with [REVIEW.md](REVIEW.md): what is in this snapshot, where to read, and who built it.

# Career Radar

[English](README.md) · [简体中文](README.zh-CN.md)

An app for Windows and Mac that finds internships and full-time jobs in Singapore, mainland
China and Hong Kong. Give it a resume and it suggests roles, reads listings from the job sites you
choose, screens them with an AI model running on your own computer, and keeps everything in
one list you can track and export to Excel.

Start with a ranked application list of 100 jobs, with up to three per company when there
are more candidates than places; all listings remain available. Follow or hide companies
without using AI, and adjust the list size and pre-graduation full-time policy in preferences.

![Career Radar home screen](docs/images/overview.webp)

## How a search goes

### 1. Import a resume

Upload a PDF, DOCX, TXT or Markdown file, or paste the text. Email, phone, profile links and
street address are removed, and you see the redacted text before anything is searched.

![Resume with contact details redacted](docs/images/resume.webp)

### 2. Choose roles and markets

The app suggests up to 12 job titles from the resume, in whatever field it shows. With an AI
connection ready, the AI reads the resume (contact details removed) and your stated wishes
and names the titles, each with a line on why. A list of about 390 roles,
compiled from the industry pages and searches of JobStreet, JobsDB, Indeed,
eFinancialCareers and MyCareersFuture, covers marketing, sales, operations, finance, HR,
design, engineering, healthcare and more, supplemented with common occupations from ISCO-08
that seldom appear on large job sites. Equal matches are ranked by employer count; keywords
come from each role's own listings or manual curation. This list fills the remaining
places, each with a score and the resume words behind it, and gives the whole answer without
an AI. Only the titles you approve are searched, and you can add your own. Each search accepts
at most 12 roles; plans from older workspaces use the first 12 and show a notice.

Use “全选” (Select all) or “刷新未勾选” (Refresh unchecked) to keep checked roles in place
and replace the rest with unseen suggestions; each refresh asks the connected AI again and
fills gaps from the list. Fewer matches shorten the list; no new matches leave it unchanged
and offer “从头再来” (Start again). Saving a resume or supplementary details brings back
“生成岗位建议” (Generate role suggestions), which resets suggestion history but keeps searched roles. Refreshing never
confirms roles: use “确认所选岗位” (Confirm selected roles) when ready.

“已搜过的岗位” (Searched roles) shows each role's last search date and saved vacancy count.
“加入本次搜索” adds one to the current selection; confirm it with the other roles, within the
12-role limit. Search records retain first/last dates and each site's last date and result count.
Generation and refresh exclude searched roles, including after “Start again”, so you can
confirm a new batch and merge its results into the same deduplicated job list.

Choosing Singapore asks for your status there: citizen, permanent resident, pass holder, or
none. MyCareersFuture takes applications only from citizens and permanent residents, so for
anyone else it is skipped before any search or AI call. The AI still judges the listings the
other Singapore sites return, so screening works whatever your status.

![Suggested roles with fit scores](docs/images/roles.webp)

### 3. Search

Each role and site becomes one task with its own search link. Most sites are read in their own
browser window, separate from your normal browser; sign in there when a site asks.
MyCareersFuture is searched by the AI model. A site with neither a reader nor an AI search is
listed as not searched, with its link to open yourself.

“一键更新” (Update) manually searches the 12 least recently searched roles, or all if fewer,
on the currently selected sites and work types. The button shows the role and site counts;
it uses AI allowance. Previously judged vacancies keep their judgments. Reminders are off,
every 3 days (default), or every 7 days: opening the app only reports overdue roles and never
starts a search. There is no background search schedule. Existing continuation and incremental
parameters are retained; current readers still revisit result pages rather than guaranteeing
a date-filtered download of new vacancies only.

![Search tasks while a site is being read](docs/images/searching.webp)

### 4. Review the list

Opening the app and finishing a search check the saved list locally, without AI or website
requests. Past source deadlines get an “已截止” (Expired) tag; date-only deadlines allow the
whole day in every time zone. “可能已下架” (Possibly removed) requires first seen over 30 days
ago, last seen over 14 days ago, and a later, complete first-to-last-page read of the same
query that did not find it. Partial, resumed, incremental and AI-only scans cannot prove absence.
Both tags collapse untouched new jobs behind an expandable count. Applied, saved and other
tracked jobs keep their tags and stay visible, even after being reset to New.

Duplicates are merged and jobs are grouped as strong, adjacent or broad fits. Each one keeps its
link to the original listing and an application status.

The Type column shows internship, full-time or part-time when the listing states it. A dashed
tag means the type comes only from your search conditions; check the original listing.
Titles stating internship, full-time or part-time count as listing evidence, including for
saved jobs whose type is unknown. A title offering both full-time and part-time defers to
the site's labels; if neither gives a type, search conditions are used.
Jobs found by both internship and full-time searches, or with no type evidence, show
“未标注” (Unlabelled). Combine the fit and type filters; each group's counts reflect the
other selection. Part-time and unlabelled buttons hide when empty unless selected.

![Job list grouped by fit](docs/images/job-list.webp)

### 5. See why the AI kept a job

For the listings it chooses, the AI notes why the job fits and what the resume is missing. The
title, company and link always come from the site, so the AI cannot make up a job.

![A job with the AI's notes on fit and gaps](docs/images/ai-notes.webp)

### 6. Export to Excel

Keep application statuses mainly in the App. Opening a new job marks it as viewed. When
you mark a job as applied or further along, it leaves the application list; the notification
lets you undo that change.

The exported Excel file is an **offline copy** you can maintain yourself or send to a friend.
Changes in the file stay in that file until you select it in **Import CSV / Excel** in the
App. Import matches record IDs when links agree, then links, removes duplicates and keeps the furthest
application status; rejected takes priority. Jobs missing from the receiving workspace are
added, so a friend can search for you and send you a file to follow up yourself.
If you have not chosen any roles, import adopts up to twelve roles saved in the file and
tells you how many it used to rank your application list. Existing roles stay as they are.
Import names job sheets it could not read; a file with no recognizable job sheet is rejected.

The workbook uses Chinese labels. Application lists come first, split into internships,
full-time, part-time and unconfirmed types, with clickable links and status dropdowns.
The All sheets show every job in each confirmed type; review and unconfirmed sheets keep
the remaining records. Multiple regions get separate sheets. Details holds the diagnostic
fields, and Search coverage shows how far each search got. A search that stopped at a
sign-in, a CAPTCHA or a page limit continues next time.

Continue searches tasks that have not read a page before resuming later pages. If a site
is signed in but shows no results on the first page, that site pauses for this round;
wait a while and click Continue. If a previously read search cannot read its saved later
page while still signed in, that task ends for this round and the next task runs. Saved
jobs remain, without claiming the site's last page was reached. Update starts again on
page one. Login or verification prompts appear only when access needs attention.

## Job sites

Read by default: LinkedIn, JobStreet, Indeed, eFinancialCareers, BOSS直聘, 智联招聘, 前程无忧,
猎聘, 实习僧, 牛客, JobsDB and the Hong Kong Labour Department's iES. Other sites can be turned on
or come with a search link to open yourself. [Source verification](docs/source-verification.md)
lists what each reader handles.

## AI

The interface is in Chinese. The first launch asks how the AI step should run; afterwards
the AI in use is shown at the top right, and **更换 AI** (change AI) opens the same choice:

- **Ollama** on your computer, the default: free, and the resume stays on your computer.
- **Your API key** for OpenAI, Anthropic, Google Gemini, DeepSeek, Alibaba Cloud Qwen,
  OpenRouter or any OpenAI-compatible service.
- **Your plan**, experimental: the Codex CLI with a ChatGPT plan, or the Claude Code CLI
  with a Claude plan, signed in on this computer. For your own use.

Qwen API defaults to `qwen3.7-plus` with thinking disabled; Gemini API defaults to
`gemini-3.5-flash-lite` with `minimal` reasoning effort. Saved earlier defaults migrate
automatically. A Claude refusal is shown as an error without retrying: screening leaves
that batch unjudged, and role suggestions fall back to the catalog with the reason shown.

The program runs the searches, removes duplicates and remembers verdicts; the model only
judges fit, one short call per batch of listings, and jobs already in your list are not
judged again. Before the model, two fixed rules leave out a listing with a senior title
(Senior, Manager, Lead, Head, Director and the like, but not an internship or traineeship)
and a MyCareersFuture listing that asks for three or more years of experience; they cost no
tokens. The model then judges whether the work fits the resume's field, and lists the years
a job asks for as a gap rather than a reason to leave it out. The model also judges what the site readers find, from the title, company and short
text on each result card; nothing is fetched again for it. It only names the cards worth
seeing, without written reasons: asked to argue for each one, a small local model turned
down too many good ones. A card says less than a full
listing, so a reader's job the model or a rule turns down stays in your list, collapsed
behind **显示不匹配** (show poor matches). The job page shows how many listings the model judged
and lists the ones it or a rule left out, with the rule's reason, so you can add a wrong
call by hand. Paid connections stop at the call and
token limits you set, and **停止 AI** (stop AI) stops them at once. **测试连接** (test)
checks a connection without spending tokens.

For the local model, install [Ollama](https://ollama.com/) and a model that can call tools:

```powershell
ollama pull qwen3.5:9b
```

The app finds the model and starts Ollama when it is not running. Without an AI connection,
everything except the AI screening and the MyCareersFuture search works.

![Local model ready](docs/images/local-model.webp)

## Run it

With Node.js 22 or later:

```powershell
npm install
npm run desktop
```

`npm start` opens the same workspace in a browser at <http://127.0.0.1:4317>, without the site
readers. The [user guide](START_HERE_USER.md) (Chinese) covers installing the Windows and Mac
apps.

## Application assistant (experimental)

The assistant is still an experiment and is off by default. Turn it on with **申请助手（实验）**
under **实验功能** at the bottom of the **简历** (Resume) page. Turning it off hides the
applications page and its buttons; the answer bank and applications are kept.

Once it is on, choose your upload resume on **申请** (Applications), then add jobs from
a job's details or the application shortlist. The assistant fills supported forms in the
background and collects questions it cannot answer in one list, with explanations when AI
is available. Review the extracted resume details, answer the remaining questions, and check
all answers before approving submission. The program never handles passwords: sign-in,
registration, verification codes and email confirmation are yours to complete. Declarations
and consent need your confirmation for each application; submission always needs your
approval. LinkedIn Easy Apply is not handled. If a submission result is unclear, the
application is frozen until you record what you found on the website; it is never retried
automatically. The answer bank lets you edit reusable information; one-time answers stay out
of it, and declaration history is reference-only. The assistant requires the desktop app.

## Privacy

Resumes, jobs and application status are stored on your computer. Job sites receive searches
and the application information you authorize the assistant to fill. Career Radar submits
only after your approval, never messages recruiters, and never gets around a site's sign-in
or CAPTCHA. See [Security and privacy](SECURITY.md) for details,
and [Design](docs/design.md) and [Contributing](CONTRIBUTING.md) for how it is built.

Screenshots use a fictional resume.

## License

Free to use for your own job search; redistribution needs permission. See [LICENSE](LICENSE).

Developed by shyfox-01.
