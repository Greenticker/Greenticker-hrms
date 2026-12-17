# Job portal integrations

Create a job once, publish it to several portals, and receive applications and status changes back.

| Portal name in the API | Boards | State |
|---|---|---|
| `zwayam` | Naukri, iimjobs, hirist (Zwayam Amplify, one API key) | Waiting for the official API details |
| `foundit` | foundit | Waiting for the official API details |
| `internshala` | Internshala (internships and jobs) | Waiting for the official API details |
| `mock` | A pretend board for development | Works; off in production |

**The three real portals send nothing yet.** Until a portal's details are filled in, a job published to it ends as `failed` with "the portal's API details are not configured yet".

## Server settings

Set these in Vercel (Project > Settings > Environment Variables), or in `.env` locally.

| Setting | Meaning |
|---|---|
| `JOB_BOARD_ENCRYPTION_KEY` | Encrypts portal credentials. Required. See below. |
| `JOB_BOARD_ENV` | `production` allows real postings. Anything else means staging. |
| `JOB_BOARD_ZWAYAM_ENABLED`, `JOB_BOARD_FOUNDIT_ENABLED`, `JOB_BOARD_INTERNSHALA_ENABLED` | Set to `true` to switch a portal on. |
| `CRON_SECRET` | Already used by the other scheduled jobs. Required here too, or nothing is sent. |
| `APP_URL` | The public address; used to build the webhook addresses. |

Create the encryption key once for each deployment:

```
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

Keep it safe. If it is lost, every portal has to be connected again. To change it, set `new-key,old-key`, save every portal connection again, then remove the old key.

## Adding a portal's credentials

Only a Super Admin (or the older Admin role) can do this. There is no screen for it yet, so these are API calls.

1. See what each portal needs: `GET /api/job-portals`. It lists the credential fields, the boards and the job details to ask for.
2. Connect:

   ```
   PUT /api/job-portals/zwayam/connection
   {"credentials": {"api_key": "..."}, "boards": ["naukri", "hirist"], "environment": "staging"}
   ```

3. The first answer includes a webhook `url` and `secret`. **They are shown once.** Give them to the portal. If they are lost, `POST /api/job-portals/zwayam/webhook` makes new ones and stops the old ones. If the portal issues the secret itself, send it as `webhookSecret` in step 2.
4. Check the credentials: `POST /api/job-portals/zwayam/test`.

Credentials come back masked. To change another setting, leave the secret fields empty or send the masked value, and the saved ones are kept.

To disconnect: `DELETE /api/job-portals/zwayam/connection`. This is refused while jobs are still on the portal, unless you add `?force=true`. After that, those jobs can only be closed on the portal itself.

## Switching between staging and production

Both must say production before a real job can be posted:

1. the server: `JOB_BOARD_ENV=production`, then redeploy;
2. the connection: `PUT .../connection` with `"environment": "production"` and the production credentials.

Close staging postings before switching. If production data is copied to a staging server, publishing is refused.

## Publishing a job

| Call | What it does |
|---|---|
| `PUT /api/recruitment/jobs/{id}/portal-details` | Experience, salary, industry, functional area, locations, and internship details |
| `POST /api/recruitment/jobs/{id}/portals/publish` | `{"targets": [{"portal": "zwayam", "boards": ["naukri"]}, {"portal": "foundit"}]}` |
| `GET /api/recruitment/jobs/{id}/portals` | Status on each board |
| `POST /api/recruitment/jobs/{id}/portals/update` | Sends the job's current details to every portal it is on |
| `POST /api/recruitment/jobs/{id}/portals/close` | Takes it off every portal, or only `{"portals": [...]}` |
| `POST /api/recruitment/postings/{id}/retry` | Tries a failed posting again |
| `GET /api/job-portals/events` | What was sent and received, without personal details |

- The job is checked first. If any board would refuse it, nothing is queued and the answer lists what to fix.
- Salary is never taken from the job's internal budget. The recruiter enters what portals may be told.
- Closing a job on the Recruitment page also closes it on every portal.
- Choosing the Naukri channel on the Recruitment page uses Zwayam once it is connected. If details are missing, the job's Naukri badge says which.

**Statuses:** `draft` (details missing), `queued`, `publishing` (being sent, or waiting for the portal's approval), `live`, `failed`, `closed`.

**Retries.** If a portal is busy or unreachable, it is tried up to 6 times over about half an hour. If a portal does not answer a publish clearly, the job may already be live, so it is **not** sent again. The posting shows `needsCheck: true`. Look on the portal, then retry with `{"notLive": true}`, or with `{"externalId": "..."}` if the job is there.

**Applications** become candidates with the board as their source. A person we already know, by e-mail or mobile number, is not added twice: the application is added to their record. HR is notified either way.

## How it runs

- Work is stored on the posting and carried out by `/api/job-portals/cron`, which Vercel calls every minute (`backend/vercel.json`; needs the Pro plan). Locally a loop does this every 10 seconds.
- Live jobs are checked every hour, and jobs waiting for approval more often.
- Calls and webhooks are logged in MongoDB (`jobPortalEvents`) with secrets removed, and deleted after 90 days. Webhook messages hold applicants' personal details.

## Filling in a portal's specification

Everything about a portal is in its one file in `backend/app/integrations/`. When the official document arrives:

1. Go through each `TODO(spec)` in the file, correct it, and delete the comment.
2. Update the made-up answers in `backend/tests/test_portal_adapters.py` to match the document's examples.
3. Set `SPEC_READY = True` last. Until then no request is sent.
4. Run `cd backend && python -m pytest` (after `pip install -r requirements-dev.txt`).
5. Try it on the portal's staging site.

To try the whole flow without a portal, connect `mock`. Its API key decides what happens: `slow`, `reject`, `busy`, `timeout`, `badkey`, or anything else for success.

## What to ask each portal

### Zwayam Amplify (Naukri, iimjobs, hirist) — `zwayam.py`

- [ ] Paths and HTTP methods to publish, update, close and check a job
- [ ] A harmless call that proves the API key works
- [ ] How the API key is sent (header name)
- [ ] The exact job field names, which are mandatory, and length limits
- [ ] The allowed lists: industry, functional area, role, city, job type
- [ ] The code for each board, and whether one call can name several boards
- [ ] Where the job id and public link are in the answer, and the error format
- [ ] The status words, and whether jobs wait for approval
- [ ] Whether a repeated publish with the same reference is ignored
- [ ] Whether applications arrive by webhook or must be fetched, with a sample message
- [ ] How webhooks are signed (header name and method)
- [ ] How resumes are delivered, and from which host names
- [ ] Rate limits, and how many job credits a publish, update or repost uses
- [ ] Staging credentials

### foundit — `foundit.py`

- [ ] Staging and production base URLs, and whether a staging site exists
- [ ] JSON or XML
- [ ] How username, password, Corp ID, Recruiter ID and API key are sent, or whether a login call returns a token
- [ ] Paths and HTTP methods to publish, update, close and check a job
- [ ] A harmless call that proves the credentials work
- [ ] The exact job field names, which are mandatory, and length limits
- [ ] The allowed lists: industry, function, role, city, job type
- [ ] Where the job id and public link are in the answer, and the error format
- [ ] The status words, and whether jobs wait for approval
- [ ] Whether a repeated publish with the same reference is ignored
- [ ] Whether webhooks exist, how they are signed, and a sample message; if not, how to fetch applications
- [ ] How resumes are delivered, and from which host names
- [ ] Rate limits, and how many job credits a publish, update or repost uses

### Internshala — `internshala.py`

- [ ] Whether an employer API is available, and on which terms
- [ ] Which credentials an employer is given, and how they are sent
- [ ] Staging and production base URLs, and whether a staging site exists
- [ ] Paths and HTTP methods to publish, update, close and check a posting, and whether internships and jobs use different ones
- [ ] A harmless call that proves the credentials work
- [ ] The exact field names for internships and for jobs, which are mandatory, and length limits
- [ ] Minimum stipend, allowed durations, and whether unpaid internships are accepted
- [ ] The allowed lists: category, skills, city
- [ ] Where the posting id and public link are in the answer, and the error format
- [ ] The status words, and whether postings wait for approval
- [ ] Whether a repeated publish with the same reference is ignored
- [ ] Whether webhooks exist, how they are signed, and a sample message; if not, how to fetch applications
- [ ] How resumes are delivered, and from which host names
- [ ] Rate limits
