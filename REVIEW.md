# Career Radar: source snapshot for review

This repository is a read-only snapshot of the private source of Career Radar, shared so
reviewers can read the code. Development history stays in the private repository; this
repository gets one commit each time it is synced. The app's public page and installers are at
[shyfox-01/career-radar](https://github.com/shyfox-01/career-radar).

## What it is

Career Radar is a desktop job-search assistant for Singapore, mainland China and Hong Kong.
It reads listings from job sites in the user's own browser session, screens them against a
resume with a local LLM, and keeps one ranked list that exports to Excel. There are two
versions in this snapshot:

| Path | What it is |
| --- | --- |
| `src/`, `test/` | The released Electron app (0.12.0). Screening, sources, resume redaction, and an application-form assistant that only submits after the user approves. It can screen on the Dify workflow below as one of its AI connections, write suggestions after the decision, and switch between a Chinese and an English interface |
| `dify-rebuild/` | The test bench where screening moved into a versioned workflow on self-hosted Dify 1.20.0 (Docker, local Ollama `qwen3.5:9b`). Browser sessions, storage and human approval stay on the user's computer. It adds a prompt-injection check, and a search for other ways to apply to MyCareersFuture jobs |
| `eval/` | The screening evaluation: rule baselines, paired tests with Holm correction, label agreement, explanation faithfulness, prompt injection, dedup sampling. The collected listings, labels and results are not included |

## Where to start reading

- `src/ai/dify.js` and the `dify` branch in `src/ai/manager.js`: the released app's Dify
  connection. It sends listing IDs and compressed text with a versioned contract, maps
  keep / drop / pending onto the app's verdicts, stops when the model step gives no verdict,
  and writes suggestions after the decision (`POST /api/workspaces/:id/ai-notes` in
  `src/server.js`). `test/dify-screening.test.js` checks that writing suggestions through the
  app leaves every decision and shortlist rank unchanged.

- `dify-rebuild/workflow/build.js` and `logic.js`: build the Dify workflow DSL. The same
  JavaScript functions run as Dify code nodes and in the Node tests.
- `dify-rebuild/src/screening.js`: the Dify client. The model returns only job IDs and a
  keep / drop / pending status. Job facts are copied from the stored record. A response
  that does not cover exactly the batch it was sent is rejected as a whole.
- `dify-rebuild/src/scan.js`: resumable page reading with SQLite checkpoints, background
  screening, and per-stage timings.
- `dify-rebuild/workflow/logic.js` (`prepare`, `sift`) and the detector step in `build.js`:
  the prompt-injection guard. A rule layer runs first, then a separate model step that only
  flags listings. Flagged listings go to a person, and an invalid detector answer fails
  closed. The evaluation is in `dify-rebuild/eval/injection-dify.mjs`.
- `dify-rebuild/src/channels.js`: finds another way to apply to a MyCareersFuture job
  (applying there needs Singpass). A fixed order (ledger, the employer's careers page, job
  boards), one hop, MCF links refused, a per-job budget, and a same-job check.
  `dify-rebuild/src/channel-agent.js` is the variant where the model picks each tool, kept for comparison.
- `dify-rebuild/test/`: 48 tests, including "unexpected output identifiers cannot write
  model-supplied job facts" and "a Dify run whose model step fell back is reported, not
  counted as a clean run".
- `src/ai/rules.js`, `src/ai/screen.js`: the deterministic rules that run before the model
  in the released app.
- `eval/evidence.mjs`, `eval/injection.mjs`, `eval/faithfulness.mjs`: the evaluation code.

## Verification records

- `docs/dify-connection-verification-2026-12-01.md`: the desktop app with Dify screening,
  2,870 unique listings from 23 sources in three markets; the shortlist and its Excel export
  matched link by link, and writing suggestions changed no decision.
- `dify-rebuild/docs/markets-verification-2026-11-29.md`: 343 unique listings from 16
  sources in three markets in one run with a made-up resume.
- `dify-rebuild/docs/speed-verification-2026-11-30.md`: stage timings across six sources.
  Screening in the background went from 774 listings in 776 s to 788 in 547 s.
- `dify-rebuild/docs/mcf-other-channels.md`: definitions and live measurements for the
  MyCareersFuture channel search, including the fixed-order and agent comparison.
- The project documents are mostly in Chinese. The code and code comments are in English.

## Run the tests

Node.js 24 or later (the Node in Electron 44).

```
npm ci
npm test
cd dify-rebuild && npm test
```

## Left out of this snapshot

- `test/fixtures/apply/real/*.html`: ten saved copies of public job pages and application
  forms from third-party employers. Their README, page list and hand-written labels are
  kept. `npm test` does not need them. Only `npm run test:real-pages` does.
- Evaluation data and results (`eval/data`, `eval/results`, `dify-rebuild/eval/results`),
  local working notes, and everything listed in `.gitignore`. The generated attack listings
  in `dify-rebuild/eval/data` are included.

## Who built it

I built this project on my own. I chose the scope and architecture, made the design
trade-offs, designed and ran the evaluations, and tested the app against live sites. Most of
the implementation was written with AI coding agents (Codex and Claude Code), working to the
rules in `CONTRIBUTING.md`. I reviewed the changes, and decisions such
as returning IDs only from the model were made from the evaluation results.

## License

Source is shared for review. See `LICENSE`: all rights reserved, apart from running the
published installers.
