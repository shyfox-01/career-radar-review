# Contributing

[Design](docs/design.md) explains how the program is put together. This page covers how to
run and check it, and the rules a source reader must follow.

## Commands

```powershell
npm install
npm test             # tests, no network
npm run format       # apply the Prettier style
npm run check        # syntax, formatting and tests; CI runs this on every push
npm start            # browser mode at http://127.0.0.1:4317 (no site readers)
npm run desktop      # the desktop app
npm run package:win  # Windows installer and portable build in dist/
npm run package:mac  # Apple silicon DMG in dist/ (on a Mac)
```

Site readers need an Electron window, so test a reader change with `npm run desktop` or the
live check below. `package:win` keeps electron-builder's cache in `.build-cache/` because
Windows cannot rename a file across drives during extraction. After a build,
`scripts/smoke-packaged.ps1` (`-Target unpacked` or `portable`) starts the built app once
and checks that its server answered.

## Releasing

Releases are published on the public `shyfox-01/career-radar` repository; the installed
Windows app updates from its latest release.

1. Raise `version` in `package.json` and commit.
2. Push a tag named after it to this source repository (`career-radar-src`), for example
   `git tag v0.8.0` then `git push origin v0.8.0`.
3. The Release workflow checks the tag against `package.json` and creates a draft release
   on the public repository; it stops if that release is already published. A Windows job
   runs `npm run check` and builds both Windows targets, and a macOS job runs the tests,
   builds the DMG and checks its signature. Each starts its build once and then uploads it
   (Windows with `latest.yml` and the blockmap) to the draft. It needs the `RELEASE_TOKEN`
   secret: a fine-grained token for that repository only, with Contents read and write.
4. Install the draft's installer, check it, write short notes in English and Chinese, and
   publish the release. Installed Windows apps pick it up on their next start.

Running the Release workflow by hand (Actions → Release → Run workflow) builds and starts
both apps without publishing anything, and keeps the DMG as a download on the run for three
days.

`nsis.guid` in `package.json` is how a new installer finds the installed copy it replaces;
changing it leaves two separate installations. `build.appId` must equal `APP_ID` in
`src/desktop/updates.js`, or Windows drops the update notification.

### Signing

Both systems ship without a paid certificate. To sign later:

- **Windows**: give electron-builder a code-signing certificate (`CSC_LINK` and
  `CSC_KEY_PASSWORD`, or a cloud signing service) in the Windows job. Keep the same
  publisher from then on: electron-updater checks that an update is signed like the
  installed app.
- **macOS**: remove `identity` and `hardenedRuntime` from `build.mac` (they select ad-hoc
  signing), add a Developer ID certificate (`CSC_LINK`, `CSC_KEY_PASSWORD`) and
  notarization credentials (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) to
  the macOS job. For self-updating, also add `zip` to `build.mac.target`, upload the zip,
  its blockmap and `latest-mac.yml`, and allow `darwin` in `shouldCheckForUpdates`.

## Checking readers against live sites

```powershell
$env:PROBE_ROOT = Join-Path $env:TEMP "career-radar-probe"
$env:PROBE_SOURCES = "sg-jobstreet,cn-liepin"
npm run check:sources
```

Each source reads one page in its own session and writes counts and sample fields under
`PROBE_ROOT`. `PROBE_SHOW=1` shows the windows; `PROBE_PAGES` sets the page limit. For a
site that needs a sign-in, `scripts/interactive-login-queue.mjs` opens the site's login
window and waits for a person to sign in; the script never handles credentials.

Record results in `docs/source-verification.md`.

## Rules for readers

- **A missing field drops the card.** A card without a title, a link, or a company (unless
  its profile sets `allowMissingCompany`) is skipped, not guessed.
- **Never make up a link.** Build a job link only from an id the card itself shows, after
  checking its format. `portal.js` has three examples.
- **Reading a page is not finishing a search.** A scan is `complete` only on a page the
  site confirms is the last. A page cap, scroll cap, sign-in prompt or CAPTCHA leaves it
  incomplete and resumable.
- **Signed in and readable are separate facts.** Check and report each on its own.
- **An empty page is not "no jobs"** unless the site shows its own no-results message.
- **Only recorded evidence makes a default.** `readingEvidence` in `src/sources/catalog.js`
  decides `defaultEnabled`.
- **Who may apply is the site's rule.** A site that takes applications only from some people
  gets an entry in `applicantRules` in `src/sources/catalog.js`, quoting its own terms with
  the date they were checked. Discovery skips it for anyone else.
- **The model never supplies a job's facts.** Its tools show numbered listings, and a saved
  job's title, company and link come from the source's record for that number. A new
  source for the model is a search tool in `src/providers/local/` that follows the rules
  above.

## Adding or repairing a source

1. Inspect the live page and find selectors for what a person sees.
2. Put them in `src/sources/adapters/portal-profiles.js`. Change `portal.js` only for
   behaviour a selector cannot express, with a comment saying why.
3. Run the live check against the real site.
4. If it read real listings, add a `readingEvidence` entry and update
   `docs/source-verification.md`.

A site without a working reader gets a search link in the catalog.

## Adding an AI connection

A service that speaks an existing format (OpenAI-compatible, Anthropic) is a preset in
`src/ai/presets.js`: its address, a suggested model, and anything it does differently, such
as the name of the reply-length parameter. A new kind of backend is a client in
`src/ai/clients/` with `complete({ system, prompt, maxOutputTokens, schema })` returning the
text and the token counts, and a status check that calls no model. Every paid call goes
through `src/ai/budget.js`; nothing calls a client around it. Clients take `fetchImpl` or
`spawnImpl`, so tests run them against fakes.

The application helper's agent reaches a model only through `src/apply/agent/models.js`
(`session` for an agent session on a page, `ask` for one answer), which passes a `wallet` to
`budget.js` so the session is also held to that wallet's daily allowance and reserve line
(`src/ai/wallets.js`). The agent runs only on a plan CLI (`agentSession` in
`src/ai/clients/cli.js`, with only the app's MCP server) or the local model. A new connection needs its wallet (`walletIdFor`), and a
plan its floor and ceiling candidates (`tierModels` in its preset); an API model's price goes
in `src/ai/prices.js` with the date it was checked. Codex's weekly reading comes only from
the `rate_limits` of its session logs (`src/ai/codex-usage.js`); tests give the manager a
stand-in `codexUsage` or a temporary `CODEX_HOME`, never the real `~/.codex`.

The agent drives each page with the tools in `src/apply/agent/tools.js` (`TOOL_NAMES`); the
program keeps its hard lines inside them, never as rules around the agent. A new tool needs its
specification and handler there, an explanation in every refusal, and a test that a model
cannot use it to send an application (`test/apply-agent-no-submit.test.js` reads every file in
`src/apply/agent/`). Tests drive the agent with a scripted agent that calls the tools as a model
would (`test/apply-agent-harness.js`), and the CLI path with a stand-in CLI that speaks MCP to
the app's tool host (`test/fixtures/apply/agent/fake-agent-cli.mjs`); the Electron flows in
`scripts/test-apply-runner.mjs` do the same on `test/fixtures/apply/agent/`.

## Measuring screening quality

A change to what the model is sent or asked (the prompt, the listing line, batch size, the
answer form, a model) is checked against a labelled set before it ships:

```powershell
npm run eval:collect   # real MyCareersFuture listings for the queries in eval/resumes.json
npm run eval:label     # confirm each case at http://127.0.0.1:4321
npm run eval:run       # every setting in eval/harness.js, two runs each, local model
```

`node eval/run.mjs --connection ollama|codex-cli|claude-cli --model <id> --effort <level>` selects a connection (default Ollama), model and CLI effort; ordinary variants use that connection's preset batch size and overhead, while `batch25` and `batch40` remain explicit comparisons.
`node eval/roles.mjs` accepts the same options and `--runs 1`, evaluates `test/role-resumes.js`, and can append a JSON array via `--resumes <file>` with `field`, `text`, regex source `expect`, and `flags` (default `iu`; optional `avoid` and boolean `technical`).
Both write connection/model/effort-labelled results under `eval/results`, including per-call tokens, seconds, truncations and failures; the role eval saves all suggestions in `results.json` and a Chinese `report.md`, and CLI runs use an in-memory budget per resume (20 calls / 200,000 tokens) without changing the app's ledger.

Each case is a sample resume and a listing, labelled keep, drop or either: should the
candidate see it? Each sample resume states its status in Singapore, and the loader refuses
one that could not apply on MyCareersFuture, where the listings come from. The labels a person confirmed are the answer key; suggestions only speed
up labelling. The run uses the app's own screening code and reports, per setting, the share
of keep cases kept and of drop cases left out, both for the listings a resume's own searches
find and for all of them, with the range over runs, tokens and seconds per listing, and the
cases most runs got wrong. A batch that failed counts as an error, never as a drop. The
`card` setting shows the model only each listing's title and company, as a site reader's
result card does. Like the app, every setting runs the fixed rules in `src/ai/rules.js`
first and counts a rule's drop as a drop; `noRules`, `rulesTitle`, `rulesYears5` and
`rulesYears2` try other rules. Listings, labels and results stay in `eval/data` and
`eval/results`, outside git.

## Measuring the application helper's model layer

```powershell
npx electron scripts/eval-apply-choices.mjs --model qwen3.5:9b
```

Runs the helper's three multiple-choice questions (where to start an application, which
saved answer a field asks for, which option means the saved answer) on the saved public pages
in `test/fixtures/apply/real`, against the hand-written answers in its `labels.js`: rules
first, then the named local model (default `CAREER_RADAR_OLLAMA_MODEL`) through the app's own
connection code, then the program's checks. It prints accuracy per question type and combined,
and every risky pick left after the checks. A change to the prompts, the checks or the model
is measured here before it ships; the target is at least 90% combined and no risky pick.

```powershell
node scripts/eval-apply-drafts.mjs --model qwen3.5:9b
```

Measures drafted answers (`src/apply/drafts.js`) on the labelled questions in
`test/fixtures/apply/drafts.js` over two made-up resumes, a business/finance student and a staff
nurse: which question type each field asks for (rules first, then the model, which may propose
a new type), then the draft from the confirmed facts `src/apply/retrieve.js` picks (rules for a
fact that answers the type as it is, else the model), then the option it becomes. It reports
identify and draft accuracy, drafts where no draft is right (target 0), drafts on declarations,
consents and voluntary questions (target 0), seconds and prompt tokens per call. Targets: at
least 90% identify and 85% draft accuracy. `--chunks` also hands each draft the same people's
resumes in chunks (`test/fixtures/apply/resumes`) and adds the questions only the resume's own
text answers, reported apart as `resumeTextSet`; drafts where no draft is right stay at 0.
`--provider codex-cli --model <id> --effort <level>` runs the same set through the app's Codex
client, about 10 tasks per call (`--batch`), since each Codex call carries some 25k tokens of
its own instructions; `--sample <share>` keeps that share of each kind of question.

```powershell
npx electron scripts/measure-apply-agent.mjs --provider=claude-cli --model=claude-haiku-5-5 --effort=low --pages=vams-job,raine-form,sierra-form --resumes=nurse --max-usd=0.10
```

Runs the agent through the app's own path (runner, AI manager, wallets, budget, the CLI with
the app's MCP tools, or `--provider=ollama --model=qwen3.5:9b`) over the saved real pages and
the synthetic forms, each applied to once with each made-up resume (the business student and
the staff nurse, with made-up contact details, their resume in chunks and a short job
description). Its data is in a temporary folder; `--max-usd` is the plan wallet's daily
allowance for the run. Per application it records the end state, sessions, tool calls, cost,
what the agent wrote and how (library, own text, adapted), what it left, and the review list's
marks. The backstop caps in `src/apply/agent/limits.js` (60 tool calls and 5 minutes for a
form of 40 fields, raised in proportion for a longer one) come from the agent-harness
experiment and the holdout exam. Write its options as
`--name=value`.

How the drafts reach the to-do cards and later forms (background drafting, "用这个", templates)
is tested without a model in `test/apply-draft-cards.test.js`, with a stand-in for the local
model on a Lever-shaped form. `test/apply-draft-safety.test.js` holds what keeps a draft or a
template from answering the wrong question: one market's work rights, one-off fields, types
only the model recognised, templates whose facts changed, and options that do not say the same.

## Rebuilding the role list

The roles suggested without an AI come from `src/domain/role-catalog.json`, built from what
employers post on the sites the app reads, plus curated ISCO-08 supplements. Rebuild it every
few months:

```powershell
npm run roles:collect   # job cards from each site's industry pages, through the app's readers
npm run roles:stats     # cleans titles, groups spellings, ranks roles by employers
npm run roles:build     # writes src/domain/role-catalog.json from scripts/role-curation.json
```

To run only the deeper MyCareersFuture collection in PowerShell, set
`$env:ROLE_SAMPLES_SITES = "sg-mcf-deep"` and run `npm.cmd run roles:collect`.
It reads up to five 100-result pages per industry without job details, resumes saved page
tasks (including empty-page checkpoints), and stops after three consecutive pages fail twice.

`roles:collect` reads JobStreet's and JobsDB's 30 industry pages, one Indeed page and one
MyCareersFuture search per industry plus up to five additional 100-result pages, and a few
eFinancialCareers searches, one at a time with
a pause between them; only list pages are read, and a site that asks for a sign-in is left
out. The cards stay in `.career-radar-data/role-samples`, outside git, and an interrupted
run continues where it stopped. `roles:stats` writes `groups.json` there: each role's
spellings, employers, fields and skill tags. Every group posted by at least two employers
enters review, without a per-page cutoff: all three-employer groups are included, and
two-employer groups are admitted only when they clearly name an occupation. New roles are reviewed into
`scripts/role-curation.json` (title, Chinese title, field, the groups it covers, and any
hand-written names and keywords) before `roles:build` adds each role's common spellings and
the keywords learned from its own listings. `test/role-resumes.js` holds made-up resumes from
many fields; tests require each field's own role in the first three suggestions, no software
or data roles for non-technical resumes, and no `avoid` matches in the first five.

The catalog contains about 390 roles. A plain `npm run roles:build` reads the original
`.career-radar-data/role-samples/samples.jsonl`; no derived sample file is needed. A role's
`stems` accepts strings for whole groups and objects to assign a group by industry:

```json
"stems": [
  "accounts",
  {
    "stem": "account",
    "fields": ["Bookkeeping & Small Practice Accounting", "Financial Accounting & Reporting"]
  }
]
```

The sales role can assign the same `account` stem with its own `fields`, such as
`["New Business Development", "Insurance"]`. A field matches the card's `subClassification`
or any entry in `categories`, as a complete, case-insensitive value after trimming and
Unicode normalization. Matching conditional rules take precedence over an unconditional
string. If no condition matches and there is no unconditional rule, or conditions point
to different roles, the card stays unassigned; a title match cannot bypass the split.
Split groups include `account`, `product designer`, `real estate`, `security manager`
and `product`. Keep the routing in curation rather than rewriting sample titles.

Common occupations missing from large job sites can be added with `manual: true`, an
`isco08` unit-group code (or an array of codes), empty `stems`, everyday aliases and four to
eight specific, hand-written keywords. These roles do not claim sample cards or learn from
them, even on an exact title match, and keep zero employers. Equally scored roles backed by
employer counts therefore come first. Keep alternate names in existing roles where possible.
Role-specific `excludedKeywords` prevent a rebuild from restoring terms rejected as too
broad during cross-industry review.

Learning excludes single words from the role's own title/aliases and words used in at least
three roles' titles/aliases, counting simple plural variants together. Only site skill tags
can supply single-word keywords; description text supplies phrases of at least two words,
and classification/category names supply none. Advertising stopwords and phrases made entirely
of stopwords or generic words are excluded from learning, without changing hand-written keywords.
Broad words such as `engineering` and `social` are also excluded. Reliable phrases suppress their standalone
components, so `brand awareness` does not teach an independent `brand` keyword. Learned
aliases must have multiple words and cannot come from an industry-split group. Hand-written
aliases and keywords remain reviewable in curation, including engineering degree names.

## Conventions

- Node 24+ (the Node in Electron 44), ES modules, no build step. Runtime dependencies are limited to resume parsing
  and the installed app's updater (`electron-updater`).
- Tests use `node:test` and never touch the network.
- Prettier formats the code (`.prettierrc.json`); Markdown and HTML are left as written.
- Code that runs inside a site's window is a plain function in the adapter, sent as text
  with `pageCall(fn, ...args)`. It can use only its arguments, which must survive
  `JSON.stringify`, and the page's own globals.
- The interface is in Chinese; English appears only in names (sites, companies, job
  titles, models). Server messages stay "English / 中文", and the interface shows the
  Chinese part. The English and Chinese READMEs say the same thing.
- Comments explain why, not what.
