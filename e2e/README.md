# HRMS automated tests (Playwright + TypeScript)

UI, API and end-to-end tests generated from **HRMS_Testing_Checklist_Results_23rd Dec.xlsx**. Each test title starts with the sheet's Test ID (`CHR-01 | …`), and the traceability report maps every result back to that ID.

> **Never run this against production.** The suite creates employees, departments, grades, payroll runs, exits and bank changes. `global-setup.ts` refuses any `API_BASE_URL` that is not `localhost` unless `ALLOW_NON_LOCAL=yes`.

## Layout

```
e2e/
├── playwright.config.ts        projects: api (*.api.spec.ts), ui (*.ui.spec.ts), e2e (*.e2e.spec.ts); reporters
├── global-setup.ts             safety check, health check, one login per role (tokens cached in .auth/)
├── .env.example                BASE_URL, API_BASE_URL, role credentials (copy to .env)
├── api/                        API clients: endpoints only, no assertions
│   ├── BaseClient.ts  AuthClient.ts  EmployeeClient.ts  OrgClient.ts  DocumentClient.ts
│   ├── LifecycleClient.ts  ExitClient.ts  AuditClient.ts  PayrollClient.ts  PolicyClient.ts  BulkClient.ts
│   ├── RecruitmentClient.ts  NotificationClient.ts  LeaveClient.ts  AttendanceClient.ts  PerformanceClient.ts
│   ├── FinanceClient.ts  BenefitsClient.ts  AssetClient.ts  HelpdeskClient.ts  ReportClient.ts  AdminClient.ts
│   └── index.ts                Api = every client bound to one signed-in user
├── pages/                      Page Objects: locators and UI actions only
│   ├── BasePage.ts  LoginPage.ts  EmployeesPage.ts  EmployeeProfilePage.ts  EmployeeFormPage.ts  AuditLogPage.ts
│   └── RecruitmentPage.ts
├── fixtures/
│   ├── test.ts                 test.extend: as(role), sessionOf(role), department, createEmployee (+ API teardown), activate, signInUi
│   ├── recruitment.ts          test.extend for Recruitment: job, candidate, shortlisted, interviewed, offered, requisitions (+ teardown)
│   ├── leave.ts                test.extend for Leave: futureDates, pastWeekday, trackLeave (+ HR cancels leftovers)
│   ├── data.ts                 unique data: valid PAN / Aadhaar / mobile / bank, requisitions, candidates, referrals, offers
│   └── files.ts                in-memory upload files (PDF, .exe, > 4 MB, CSV)
├── utils/                      env.ts (dotenv + safety), auth.ts (API login incl. e-mail OTP), policies.ts, checks.ts (notified, auditFor)
├── reporters/traceability-reporter.ts   results keyed by sheet Test ID
├── scripts/                    report-lib.ts (HTML + Excel builder), build-report.ts, start-backend.js, start-frontend.js
├── test-cases/catalog.json     all 220 sheet cases (13 modules), the source of the traceability report
└── tests/<module>/<module>.api|ui|e2e.spec.ts
    core-hr  recruitment  leave  attendance  performance  payroll  finance  benefits
    assets  policies  helpdesk  reports (Reports & Audit)  admin
```

## Setup

```bash
cd e2e
npm install
npx playwright install chromium     # or set BROWSER_CHANNEL=chrome to use the installed Chrome
cp -n .env.example .env             # first time only (-n never overwrites an existing .env); then fill in the passwords
```

Role mapping (sheet → app): ESS → EMPLOYEE, Manager → MANAGER, HR → HR, Admin → ADMIN, Super Admin → SUPER_ADMIN, Finance → FINANCE, Accounts → ACCOUNTS, Auditor → AUDITORS. `HR2_*` is a second HR-capable user (for example ADMIN_1), used as the separate checker in maker-checker steps.

### A disposable backend and frontend

Two terminals in `e2e/` (PowerShell, cmd or Git Bash):

```bash
npm run backend     # API on :5055 with fresh seeded data in e2e/.qa-data every start, no e-mail, no Mongo
npm run frontend    # app on :3056, talking to that API
```

Without e-mail, invite links and sign-in codes come back in the API responses (`devInviteLink`, `devOtp`), which the suite uses. The backend uses whichever `python` is on PATH (an active virtualenv wins); it needs the packages in `backend/requirements.txt`.

The backend allows **10 password set-ups per 15 minutes per IP**. A full run uses 6. Restart the backend before running the suite twice in a row.

## Run

```bash
npm test                              # all layers
npm run test:api                      # API only
npm run test:ui                       # browser only
npm run test:e2e                      # UI action + API verification
npm run test:core-hr                  # one module; also test:recruitment, test:leave, test:attendance,
                                      # test:performance, test:payroll, test:finance, test:benefits, test:assets,
                                      # test:policies, test:helpdesk, test:reports-audit, test:admin
npx playwright test -g "REC-C02"      # one sheet Test ID
PW_VIDEO=on npm test                  # keep videos of failures (needs: npx playwright install ffmpeg)
```

## Reports (in `reports/`)

| File | What it is |
|---|---|
| `traceability.html` | One row per sheet Test ID: scenario, expected result, manual status from the sheet, automated verdict, every test with its failure message |
| `traceability.xlsx` | The same as Excel: Summary, Traceability, Automated tests, Failures |
| `html/index.html` | Playwright report with traces and screenshots of failures (`npm run report:open`) |
| `results.json`, `junit.xml` | Machine-readable results for CI |

`npm run report` rebuilds the traceability report from the last run.

## Conventions

- Assertions live only in specs. Pages hold locators and API clients hold endpoints.
- Every test creates its own data (unique names, PAN, Aadhaar, e-mail) and cleans up through the API. Employees cannot be deleted (records are retained), so they are set INACTIVE with login disabled.
- Locators use role, label, placeholder and text. Where the app has a `<label>` without `for=`, `BasePage.fieldNextTo()` finds the input next to it (see the gap analysis).
- No fixed sleeps: only web-first assertions and auto-waiting.
- Two preconditions are handled by the suite: the seeded ESS account must have acknowledged the mandatory policies (global setup does this), and a newly created employee must finish the 7-step onboarding wizard before the portal opens. The UI flows that need an employee session therefore use the seeded ESS account and restore its values afterwards.
- A second backend can run beside your own (for example on :5077): set `API_BASE_URL`, `BASE_URL` and `QA_AUTH_DIR` (token cache folder) for that run so it does not overwrite `.auth/`.
- Browser `confirm()` prompts are accepted explicitly in the test (`page.once('dialog', …)`); Playwright dismisses them otherwise.
