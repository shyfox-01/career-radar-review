# Career Radar: source snapshot for review

This repository is a read-only snapshot of the private source of Career Radar, shared so
reviewers can read the code. It has a single commit. Development history stays in the
private repository. The app's public page and installers are at
[shyfox-01/career-radar](https://github.com/shyfox-01/career-radar).

## What it is

Career Radar is a desktop job-search assistant for Singapore, mainland China and Hong Kong.
It reads listings from job sites in the user's own browser session, screens them against a
resume with a local LLM, and keeps one ranked list that exports to Excel. There are two
versions in this snapshot:

| Path | What it is |
| --- | --- |
| `src/`, `test/` | The released Electron app (0.11.x). Screening, sources, resume redaction, and an application-form assistant that only fills forms after the user reviews them |
| `dify-rebuild/` | A rebuild that moves screening into a versioned workflow on self-hosted Dify 1.20.0 (Docker, local Ollama `qwen3.5:9b`). Browser sessions, storage and human approval stay on the user's computer |
| `eval/` | The screening evaluation: rule baselines, paired tests with Holm correction, label agreement, explanation faithfulness, prompt injection, dedup sampling. The collected listings, labels and results are not included |

## Where to start reading

- `dify-rebuild/workflow/build.js` and `logic.js`: build the Dify workflow DSL. The same
  JavaScript functions run as Dify code nodes and in the Node tests.
- `dify-rebuild/src/screening.js`: the Dify client. The model returns only job IDs and a
  keep / drop / pending status. Job facts are copied from the stored record. A response
  that does not cover exactly the batch it was sent is rejected as a whole.
- `dify-rebuild/src/scan.js`: resumable page reading with SQLite checkpoints, background
  screening, and per-stage timings.
- `dify-rebuild/test/`: 23 tests, including "unexpected output identifiers cannot write
  model-supplied job facts" and "a Dify run whose model step fell back is reported, not
  counted as a clean run".
- `src/ai/rules.js`, `src/ai/screen.js`: the deterministic rules that run before the model
  in the released app.
- `eval/evidence.mjs`, `eval/injection.mjs`, `eval/faithfulness.mjs`: the evaluation code.

## Verification records

- `dify-rebuild/docs/markets-verification-2026-11-29.md`: 343 unique listings from 16
  sources in three markets in one run with a made-up resume.
- `dify-rebuild/docs/speed-verification-2026-11-30.md`: stage timings across six sources.
  Screening in the background went from 774 listings in 776 s to 788 in 547 s.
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
- Evaluation data and results (`eval/data`, `eval/results`), local working notes, and
  everything listed in `.gitignore`.

## Who built it

I built this project on my own. I chose the scope and architecture, made the design
trade-offs, designed and ran the evaluations, and tested the app against live sites. Most of
the implementation was written with AI coding agents (Codex and Claude Code), working to the
rules in `CONTRIBUTING.md`. I reviewed the changes, and decisions such
as returning IDs only from the model were made from the evaluation results.

## License

Source is shared for review. See `LICENSE`: all rights reserved, apart from running the
published installers.
