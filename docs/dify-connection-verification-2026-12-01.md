# Dify connection in the desktop app: live run, 2026-12-01

The released desktop app (0.12.0) with the AI connection set to "Dify workflow
(self-hosted)": Dify 1.20.0 in local Docker, the screening workflow from
`dify-rebuild/workflow/build.js`, Ollama `qwen3.5:9b`. Made-up resume (`Alex Tan`, a data
analyst), role "Data Analyst", full-time, Singapore, mainland China and Hong Kong, Singapore
status "pass" (so MyCareersFuture is skipped).

## Search

One batch over 23 sources, 130 pages, 2,870 unique listings (Singapore 1,035, mainland China
1,062, Hong Kong 773). Stop reasons per route:

| Stop reason | Routes |
| --- | ---: |
| Page limit for the batch, can continue | 4 |
| Last page reached | 3 |
| Sign-in needed | 4 |
| Site not showing results yet | 3 |
| Scroll limit | 1 |
| Pagination did not advance | 1 |
| Paused, site temporarily unavailable (BOSS直聘) | 1 |
| No reader in the app (InternSG, Careers@Gov, JobsCentral, 应届生求职网, CTgoodjobs, CPJobs) | 6 |

## Screening

Only listings whose title names the role are sent to the AI; 2,080 were not. Fixed rules
dropped 166 ("the title is a senior post"). The Dify workflow judged the rest in 52 calls,
105,010 tokens: 358 keep, 106 drop, 160 held for the person ("待人工判断").

Ranking produced a 100-job shortlist (Singapore 94, Hong Kong 6). The Excel export's shortlist
sheets hold the same 100 links in the same order as the app.

## Suggestions after the decision

With the notes workflow key set, two clicks on "Write suggestions for the shortlist" wrote
notes for the top 24 shortlisted jobs, about 12 s per 12 jobs. Before and after, all 2,870
jobs had the same verdict, hold, drop reason and shortlist rank. These listings carry only a
title and company, so the gap note reads "Job details not read".

## Stop on failure

On a copy of this run's data, the Hong Kong JobsDB source was read again with its verdicts
cleared, and the workflow calls were relayed to the Dify demo screening workflow with its
simulated model step set to return nothing. After one call the app stopped screening with
"Dify finished, but the model gave no verdict; screening stopped"; 64 jobs stayed without a
verdict, to be screened in the next search.
