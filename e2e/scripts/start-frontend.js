// Starts the frontend for the tests on http://localhost:3056, talking to the test backend on :5055.
const { spawn } = require('child_process');
const path = require('path');
spawn('npx vite --port 3056 --strictPort', {
  cwd: path.resolve(__dirname, '..', '..', 'frontend'),
  env: { ...process.env, VITE_BACKEND_URL: 'http://localhost:5055' },
  stdio: 'inherit',
  shell: true,
});
