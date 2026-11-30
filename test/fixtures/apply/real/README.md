# Saved public application pages

Ten public job pages and application forms, each read once on 2026-11-21 as a visitor (no
sign-in, nothing clicked or typed) by `scripts/capture-real-pages.mjs`. They are trimmed
copies used only as offline test inputs for the page reader. They are not maintained, and
the live pages may have changed since.

Each snapshot is the rendered page after it settled, with every `<script>`, `<noscript>`,
frame, embedded object and inline event handler removed; all form values, checked states and
selected options cleared; and token meta tags emptied. The styles the page applied are kept
inline (linked stylesheets were read and inlined), and a `<base href>` points at the address
the page was read from. One recruiter's contact details in a job description (`vams-job`)
were replaced with placeholders. The pages hold no data about the person using Career Radar.

`npm run test:real-pages` serves each file at its own address with scripts off and every
other request refused, runs the app's page reader, and reports field counts, unreadable
questions and ways to start an application. It fails when more than five questions on the
application forms cannot be read, or when a question in `labels.js` (`QUESTIONS`) is read
differently. `labels.js` holds the hand-written answers.
`pages.json` lists the pages, the address each was read from, and what the reader found on
the live page when it was saved.

| File | Kind | Source address | Address after redirects |
| --- | --- | --- | --- |
| ocbc-job | job page | https://ocbc.wd102.myworkdayjobs.com/External/job/OCBC-Singapore/Internship--Global-Markets--Corporate-Sales---Structuring--Jan---Jun-2027-_JR00011351 | https://ocbc.wd102.myworkdayjobs.com/zh-CN/External/job/OCBC-Singapore/Internship--Global-Markets--Corporate-Sales---Structuring--Jan---Jun-2027-_JR00011351 |
| ey-yello-job | job page | https://eyglobal.yello.co/jobs/Lko_Jl4A9cd8kudLoLRXFw?job_board_id=c1riT--B2O-KySgYWsZO1Q | same |
| marriott-job | job page | https://careers.marriott.com/intern-area-operations-sales-marketing-distribution-jan-june-2027/job/PDX_MI_DF734B71-1903-4840-A8F9-D640C498A237_22331756 | same, with `?utm_source=marriottcareers&utm_medium=referralwebsite` added |
| raine-job | job page | https://jobs.lever.co/raine/7ce3c933-b860-4a6f-8c2a-a83d51608972 | same |
| vams-job | job page | https://jobs.smartrecruiters.com/VAMS/743999657226968-data-analyst-for-singapore | same |
| raine-form | application form | https://jobs.lever.co/raine/7ce3c933-b860-4a6f-8c2a-a83d51608972/apply | same |
| shopback-form | application form | https://jobs.lever.co/shopback-2/df5ed7cf-eb1f-4f17-ad11-35ad6011412c/apply | same |
| graviton-form | application form | https://job-boards.greenhouse.io/globalcampus/jobs/8780785002 | https://job-boards.greenhouse.io/globalcampus?error=true |
| applovin-form | application form | https://job-boards.greenhouse.io/applovin/jobs/4713039006 | same |
| sierra-form | application form | https://jobs.ashbyhq.com/Sierra/eb8e8b58-394b-43f0-b9bd-4f1407d9aa17/application | same |

The OCBC job page opened in its Chinese version because the window used this computer's
language. `graviton-form` had closed by the capture date: its address led to the employer's
job board, so it now stands for a job that is no longer open.
