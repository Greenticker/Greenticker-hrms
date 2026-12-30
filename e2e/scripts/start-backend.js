// Starts a throw-away HRMS backend for the tests on http://localhost:5055.
// Fresh seeded data every start (kept in e2e/.qa-data, never your real store), no e-mail, no Mongo.
// Works from PowerShell, cmd or Git Bash. Uses whichever `python` is on PATH (an active .venv wins).
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const here = path.resolve(__dirname, '..');
const data = path.join(here, '.qa-data');
fs.rmSync(data, { recursive: true, force: true });
fs.mkdirSync(path.join(data, 'uploads'), { recursive: true });

const blank = [
  'MONGODB_URI', 'MONGO_URI', 'RESEND_API_KEY', 'RESEND_FROM', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS',
  'SMTP_KEY', 'MAIL_FROM', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'VERCEL',
];
const env = { ...process.env };
for (const k of blank) env[k] = '';
Object.assign(env, {
  AUTOPILOT_LOOP: 'off',
  INTIMATION_EMAILS: 'off',
  APP_ENV: 'development',
  NODE_ENV: 'development',
  JWT_SECRET: 'qa-local-secret-qa-local-secret-qa',
  JOB_BOARD_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64url') + '=',
  HRMS_DATA_FILE: path.join(data, 'store.json'),
  HRMS_UPLOADS_DIR: path.join(data, 'uploads'),
});

const child = spawn('python', ['-m', 'uvicorn', 'app.main:app', '--port', '5055'], {
  cwd: path.resolve(here, '..', 'backend'),
  env,
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 0));
process.on('SIGINT', () => child.kill('SIGINT'));
