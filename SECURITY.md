# Security and privacy

Career Radar is a single-user app for your own computer. Its server listens on
`127.0.0.1` only and has no login of its own; do not expose it to a network.

## What is stored

The redacted resume, preferences, search plan, jobs and application status are saved as
JSON in the local data folder (`.career-radar-data` from source, `CareerRadarData` beside
the portable app, or the user's app-data folder when installed or on a Mac;
`CAREER_RADAR_DATA_DIR` overrides it). An uploaded resume file is parsed in memory and not saved.

The same folder holds the AI settings, today's AI usage, and the screening verdicts already
given, so a listing is not sent again. An API key is encrypted with the operating system's
key store (Windows DPAPI, the macOS Keychain) before it is saved. Where no key store is
available, as in the standalone browser version, the key is kept in memory only and asked
for again after a restart. A saved key is never sent back to the interface.

Each job site has its own isolated browser session. You type credentials into the site's
own page; Career Radar never reads them, and the sessions are separate from your normal
browser. The sessions are kept in `%APPDATA%\Career Radar` on Windows, for the portable app
too, and in `~/Library/Application Support/Career Radar` on a Mac. **断开** (disconnect)
clears a site's session.

## What is sent where

- **Job sites** receive the searches made in their windows, as they would from any
  browser.
- **The AI connection you choose** receives what screening needs after you confirm a
  search: the redacted resume, shortened, and for each listing its title, company, level,
  minimum years, up to six skills and a short excerpt of its requirements. Links and the
  search plan are not sent.
  - **Ollama** runs on this computer, so nothing leaves it. The app refuses an Ollama
    address that is not on this computer.
  - **An API key** connection (OpenAI, Anthropic, Google Gemini, DeepSeek, Alibaba Cloud,
    OpenRouter or another OpenAI-compatible service) sends it to that service over https,
    billed to your key.
  - **A plan CLI** (Codex for a ChatGPT plan, Claude Code for a Claude plan) sends it to
    OpenAI or Anthropic through the CLI you have signed in to on this computer, counted
    against your plan. These are for your own use; the plan's terms apply.
- **MyCareersFuture** receives search keywords and the employment type, not the resume. It
  receives nothing when your status in Singapore is one it does not accept applications from.
- **GitHub** receives an update check each time the installed Windows app starts, which
  shows it your IP address. The check carries no ID of your computer. The portable app, the
  Mac app and a source build do not check.

There is no Career Radar account and no telemetry. Cloud AI is used only when you choose an
API key or plan connection; the default is the local model.

Redaction removes email addresses, phone numbers, profile links and lines that look like
a street address, in English or Chinese. Year ranges and dates such as 2021-2023 are kept,
since they show how long someone studied or worked. Names and unusual formats can survive
it, so read the preview before searching.

## Protections

- Site windows are sandboxed, context-isolated, and can navigate only within that site's
  own domains.
- The model refers to listings by number; a saved job's title, company and link are
  copied from the site's record, so it cannot invent a listing.
- The app starts only these programs: the Ollama already installed; the Codex or Claude
  Code CLI, when you choose one; and, when the installed Windows app quits, an update
  installer it downloaded. Each runs without a shell and with fixed arguments. A CLI runs
  in an empty temporary folder with its tools, extensions and saved sessions turned off,
  and any API key in the environment is removed so the plan, not a key, is used.
- Paid AI calls stop at limits you set: calls and tokens per search and per day. Each call
  reserves its worst case before it is made, so a fault stops at a limit, not after it. An
  out-of-credit or rejected-key answer stops AI calls until you resume them, repeated
  failures pause a connection for ten minutes, and **停止 AI** (stop AI) stops them at once.
- Updates come only from the project's GitHub releases, and each file's SHA-512 is checked
  against the release before it runs. The installers are not code-signed, so that check
  proves the file matches the release, not who published it.
- The Mac app is signed ad hoc, not with an Apple certificate, and does not update itself.
- CSV cells that start with a formula character are prefixed with an apostrophe, so a job
  title cannot run as a formula.
- Uploads are limited to 10 MB of PDF, DOCX, TXT or Markdown.

## Limits

- Anyone with access to your account on the computer can read the data folder and site
  sessions.
- Site windows run each site's own code. A compromised job site is contained to its
  window, not made harmless.
- Text in a listing could try to steer the model. At worst it keeps the wrong jobs or
  writes wrong notes; it has no other tools.
- An API service or plan provider handles what it receives under its own terms and
  retention rules, not Career Radar's.
- Three dependencies parse resumes (`pdf-parse`, `mammoth`, `jszip`) and one installs
  updates (`electron-updater`). Their versions are pinned, not audited.
- Whether automated reading is allowed is up to each site's terms.

## Reporting a problem

Open an issue with the app version and steps to reproduce, using fictional data. Never
attach a real resume, export or data folder.
