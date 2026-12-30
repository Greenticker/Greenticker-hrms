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
│   └── index.ts                Api = every client bound to one signed-in user
├── pages/                      Page Objects: locators and UI actions only
│   ├── BasePage.ts  LoginPage.ts  EmployeesPage.ts  EmployeeProfilePage.ts  EmployeeFormPage.ts  AuditLogPage.ts
├── fixtures/
│   ├── test.ts                 test.extend: as(role), sessionOf(role), department, createEmployee (+ API teardown), activate, signInUi
│   ├── data.ts                 unique data: valid PAN / Aadhaar / mobile / bank, timestamps + UUIDs
│   └── files.ts                in-memory upload files (PDF, .exe, > 4 MB, CSV)
├── utils/                      env.ts (dotenv + safety), auth.ts (API login incl. e-mail OTP), policies.ts
├── reporters/traceability-reporter.ts   results keyed by sheet Test ID
├── scripts/                    report-lib.ts (HTML + Excel builder), build-report.ts
├── test-cases/catalog.json     all 220 sheet cases (13 modules), the source of the traceability report
└── tests/<module>/<module>.api|ui|e2e.spec.ts
```

## Setup

```bash
cd e2e
npm install
npx playwright install chromium     # or set BROWSER_CHANNEL=chrome to use the installed Chrome
cp -n .env.example .env             # first time only (-n never overwrites an existing .env); then fill in the passwords
```

Role mapping (sheet → app): ESS → EMPLOYEE, Manager → MANAGER, HR → HR, Admin → ADMIN, Super Admin → SUPER_ADMIN, Finance → FINANCE, Accounts → ACCOUNTS, Auditor → AUDITORS. `HR2_*` is a second HR-capable user (for example ADMIN_1), used as the separate checker in maker-checker steps.

### A disposable backend

Start the API with a throw-away data file and no e-mail, so invite links and sign-in codes come back in the API responses (`devInviteLink`, `devOtp`):

```bash
cd backend
MONGODB_URI= RESEND_API_KEY= SMTP_HOST= AUTOPILOT_LOOP=off APP_ENV=development \
JWT_SECRET=<any-32-chars> HRMS_DATA_FILE=/tmp/hrms-qa/store.json HRMS_UPLOADS_DIR=/tmp/hrms-qa/uploads \
python -m uvicorn app.main:app --port 5055
cd ../frontend && VITE_BACKEND_URL=http://localhost:5055 npx vite --port 3056
```

The backend allows **10 password set-ups per 15 minutes per IP**. A full run uses 6. Restart the backend before running the suite twice in a row.

## Run

```bash
npm test                              # all layers
npm run test:api                      # API only
npm run test:ui                       # browser only
npm run test:e2e                      # UI action + API verification
npx playwright test tests/core-hr     # one module
npx playwright test -g "CHR-C02"      # one sheet Test ID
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
