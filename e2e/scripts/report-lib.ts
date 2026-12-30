import * as fs from 'fs';
import * as path from 'path';
import ExcelJS from 'exceljs';

/**
 * Builds the traceability report (HTML + Excel) from reports/traceability.json and test-cases/catalog.json.
 * One row per sheet Test ID: the manual result from the checklist next to the automated result of this run.
 */
interface CatalogRow { module: string; moduleSlug: string; id: string; section: string; role: string; riskLevel?: string; scenario: string; steps: string; expected: string; type: string; manualStatus?: string; manualRemarks?: string }
interface RunRow { testId: string; title: string; project: string; file: string; status: string; durationMs: number; error: string }
type Verdict = 'PASS' | 'FAIL' | 'NOT RUN';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const firstLine = (s: string) => (s || '').split('\n').find((l) => l.trim())?.trim() ?? '';

function verdictOf(runs: RunRow[]): Verdict {
  const ran = runs.filter((r) => r.status !== 'skipped');
  if (!ran.length) return 'NOT RUN';
  return ran.every((r) => r.status === 'passed') ? 'PASS' : 'FAIL';
}

export async function buildReport(reportsDir: string): Promise<void> {
  const root = path.resolve(__dirname, '..');
  const catalog: CatalogRow[] = JSON.parse(fs.readFileSync(path.join(root, 'test-cases', 'catalog.json'), 'utf-8'));
  const run = JSON.parse(fs.readFileSync(path.join(reportsDir, 'traceability.json'), 'utf-8'));
  const results: RunRow[] = run.results;
  const byId = new Map<string, RunRow[]>();
  for (const r of results) byId.set(r.testId, [...(byId.get(r.testId) || []), r]);
  const modulesRun = new Set(catalog.filter((c) => byId.has(c.id)).map((c) => c.module));

  const rows = catalog.map((c) => {
    const runs = byId.get(c.id) || [];
    return { ...c, runs, verdict: verdictOf(runs), automated: runs.length > 0 };
  });
  const inScope = rows.filter((r) => modulesRun.has(r.module));
  const unmapped = results.filter((r) => r.testId === 'UNMAPPED' || !catalog.some((c) => c.id === r.testId));
  const count = (xs: { verdict: Verdict }[], v: Verdict) => xs.filter((x) => x.verdict === v).length;
  const tests = { total: results.length, passed: results.filter((r) => r.status === 'passed').length, failed: results.filter((r) => r.status === 'failed' || r.status === 'timedOut').length, skipped: results.filter((r) => r.status === 'skipped').length };
  const byProject = ['api', 'ui', 'e2e'].map((p) => ({ p, total: results.filter((r) => r.project === p).length, passed: results.filter((r) => r.project === p && r.status === 'passed').length }));
  const defects = results.filter((r) => r.status === 'failed' || r.status === 'timedOut');
  const moduleStats = [...new Set(catalog.map((c) => c.module))].map((m) => {
    const ms = rows.filter((r) => r.module === m);
    return { module: m, cases: ms.length, automated: ms.filter((r) => r.automated).length, pass: count(ms, 'PASS'), fail: count(ms, 'FAIL'), notRun: count(ms, 'NOT RUN') };
  });

  // ------------------------------------------------------------------ HTML
  const badge = (v: string) => `<span class="b ${v.replace(/\s/g, '').toLowerCase()}">${esc(v)}</span>`;
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>HRMS automated test report</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;color:#1f2937;background:#f8fafc}
header{background:#0f3d3e;color:#fff;padding:24px 32px}header h1{margin:0 0 4px;font-size:22px}header p{margin:0;opacity:.85}
main{padding:24px 32px;max-width:1400px}
.cards{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:24px}.card{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px 18px;min-width:150px}
.card .n{font-size:26px;font-weight:700}.card .l{font-size:12px;color:#6b7280;text-transform:uppercase;letter-spacing:.04em}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #e5e7eb;margin-bottom:28px}
th,td{border-bottom:1px solid #e5e7eb;padding:8px 10px;text-align:left;vertical-align:top;font-size:13px}th{background:#f1f5f9;font-size:12px;text-transform:uppercase;letter-spacing:.03em}
.b{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700}
.pass,.passed{background:#dcfce7;color:#166534}.fail,.failed,.timedout{background:#fee2e2;color:#991b1b}.notrun,.skipped{background:#e5e7eb;color:#374151}
.blocked{background:#fef3c7;color:#92400e}
details{margin:2px 0}summary{cursor:pointer}code,pre{font-family:ui-monospace,Consolas,monospace;font-size:12px}pre{white-space:pre-wrap;background:#f8fafc;border:1px solid #e5e7eb;padding:8px;border-radius:6px;max-height:240px;overflow:auto}
h2{font-size:17px;margin:28px 0 10px}td:first-child{white-space:nowrap}.muted{color:#6b7280}
</style></head><body>
<header><h1>HRMS automated test report</h1>
<p>Run ${esc(run.startedAt)} → ${esc(run.finishedAt)} · target ${esc(run.baseUrl)} (UI), ${esc(run.apiBaseUrl)} (API) · source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx</p></header>
<main>
<div class="cards">
<div class="card"><div class="n">${inScope.length}</div><div class="l">Sheet cases in scope</div></div>
<div class="card"><div class="n" style="color:#166534">${count(inScope, 'PASS')}</div><div class="l">Cases passed</div></div>
<div class="card"><div class="n" style="color:#991b1b">${count(inScope, 'FAIL')}</div><div class="l">Cases failed</div></div>
<div class="card"><div class="n">${tests.total}</div><div class="l">Automated tests</div></div>
<div class="card"><div class="n" style="color:#166534">${tests.passed}</div><div class="l">Tests passed</div></div>
<div class="card"><div class="n" style="color:#991b1b">${tests.failed}</div><div class="l">Tests failed</div></div>
${byProject.map((b) => `<div class="card"><div class="n">${b.passed}/${b.total}</div><div class="l">${b.p.toUpperCase()} passed</div></div>`).join('')}
</div>
<h2>Modules</h2>
<table><thead><tr><th>Module</th><th>Sheet cases</th><th>Automated</th><th>Pass</th><th>Fail</th><th>Not run</th></tr></thead><tbody>
${moduleStats.map((m) => `<tr><td>${esc(m.module)}</td><td>${m.cases}</td><td>${m.automated}</td><td>${m.pass}</td><td>${m.fail}</td><td>${m.notRun}${m.automated ? '' : ' <span class="muted">(module not automated yet)</span>'}</td></tr>`).join('')}
</tbody></table>
<h2>Traceability: sheet Test ID → automated result</h2>
<table><thead><tr><th>Test ID</th><th>Role</th><th>Scenario</th><th>Expected result (sheet)</th><th>Manual (23 Dec)</th><th>Automated</th><th>Tests</th></tr></thead><tbody>
${inScope.map((r) => `<tr><td><b>${esc(r.id)}</b>${r.riskLevel ? `<div class="muted">${esc(r.riskLevel)} risk</div>` : ''}</td><td>${esc(r.role)}</td><td>${esc(r.scenario)}</td><td>${esc(r.expected)}</td>
<td>${badge(r.manualStatus || '—')}</td><td>${badge(r.verdict)}</td>
<td>${r.runs.map((t) => `<details><summary>${badge(t.status)} <code>${esc(t.project)}</code> ${esc(t.title.replace(/^[A-Z]+-C?\d+\s*\|\s*/, ''))}</summary>${t.error ? `<pre>${esc(t.error)}</pre>` : ''}<div class="muted">${esc(t.file)} · ${(t.durationMs / 1000).toFixed(1)} s</div></details>`).join('')}</td></tr>`).join('')}
</tbody></table>
<h2>Failures (${defects.length})</h2>
${defects.length ? `<table><thead><tr><th>Test ID</th><th>Layer</th><th>Test</th><th>Failure</th></tr></thead><tbody>
${defects.map((d) => `<tr><td><b>${esc(d.testId)}</b></td><td>${esc(d.project)}</td><td>${esc(d.title)}</td><td><pre>${esc(d.error)}</pre></td></tr>`).join('')}</tbody></table>` : '<p>None.</p>'}
${unmapped.length ? `<h2>Tests not mapped to a sheet ID (${unmapped.length})</h2><ul>${unmapped.map((u) => `<li>${esc(u.title)}</li>`).join('')}</ul>` : ''}
<p class="muted">Full step-by-step traces, screenshots and videos of failures: reports/html/index.html (npx playwright show-report reports/html).</p>
</main></body></html>`;
  fs.writeFileSync(path.join(reportsDir, 'traceability.html'), html);

  // ------------------------------------------------------------------ Excel
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Playwright QA automation';
  const head = (ws: ExcelJS.Worksheet) => { ws.getRow(1).font = { bold: true }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } }; ws.views = [{ state: 'frozen', ySplit: 1 }]; };
  const color = (cell: ExcelJS.Cell, v: string) => {
    const map: Record<string, string> = { PASS: 'FFDCFCE7', passed: 'FFDCFCE7', FAIL: 'FFFEE2E2', failed: 'FFFEE2E2', timedOut: 'FFFEE2E2', 'NOT RUN': 'FFE5E7EB', skipped: 'FFE5E7EB' };
    if (map[v]) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: map[v] } };
  };

  const s = wb.addWorksheet('Summary');
  s.columns = [{ header: 'Module', key: 'module', width: 28 }, { header: 'Sheet cases', key: 'cases', width: 12 }, { header: 'Automated', key: 'automated', width: 12 },
    { header: 'Pass', key: 'pass', width: 8 }, { header: 'Fail', key: 'fail', width: 8 }, { header: 'Not run', key: 'notRun', width: 10 }];
  moduleStats.forEach((m) => s.addRow(m));
  s.addRow({});
  s.addRow({ module: 'Run started', cases: run.startedAt });
  s.addRow({ module: 'Run finished', cases: run.finishedAt });
  s.addRow({ module: 'Automated tests (passed / total)', cases: `${tests.passed} / ${tests.total}` });
  head(s);

  const t = wb.addWorksheet('Traceability');
  t.columns = [{ header: 'Test ID', key: 'id', width: 10 }, { header: 'Module', key: 'module', width: 16 }, { header: 'Section', key: 'section', width: 20 },
    { header: 'Role', key: 'role', width: 12 }, { header: 'Scenario', key: 'scenario', width: 40 }, { header: 'Expected result', key: 'expected', width: 50 },
    { header: 'Manual status (23 Dec)', key: 'manual', width: 14 }, { header: 'Automated status', key: 'verdict', width: 14 },
    { header: 'Tests (pass / total)', key: 'tests', width: 14 }, { header: 'Failure summary', key: 'fail', width: 70 }];
  for (const r of rows) {
    const row = t.addRow({ id: r.id, module: r.module, section: r.section, role: r.role, scenario: r.scenario, expected: r.expected, manual: r.manualStatus,
      verdict: r.verdict, tests: r.runs.length ? `${r.runs.filter((x) => x.status === 'passed').length} / ${r.runs.length}` : '',
      fail: r.runs.filter((x) => x.status !== 'passed').map((x) => `[${x.project}] ${x.title.replace(/^[A-Z]+-C?\d+\s*\|\s*/, '')}: ${firstLine(x.error)}`).join('\n') });
    color(row.getCell('verdict'), r.verdict);
    row.alignment = { wrapText: true, vertical: 'top' };
  }
  head(t);

  const d = wb.addWorksheet('Automated tests');
  d.columns = [{ header: 'Test ID', key: 'testId', width: 10 }, { header: 'Layer', key: 'project', width: 8 }, { header: 'Test', key: 'title', width: 90 },
    { header: 'Status', key: 'status', width: 10 }, { header: 'Duration (s)', key: 'dur', width: 12 }, { header: 'File', key: 'file', width: 36 }, { header: 'Error', key: 'error', width: 90 }];
  for (const r of results) {
    const row = d.addRow({ ...r, dur: +(r.durationMs / 1000).toFixed(1), error: firstLine(r.error) });
    color(row.getCell('status'), r.status);
  }
  head(d);

  const f = wb.addWorksheet('Failures');
  f.columns = [{ header: 'Test ID', key: 'testId', width: 10 }, { header: 'Layer', key: 'project', width: 8 }, { header: 'Test', key: 'title', width: 80 }, { header: 'Failure', key: 'error', width: 110 }];
  defects.forEach((x) => { const row = f.addRow(x); row.alignment = { wrapText: true, vertical: 'top' }; });
  head(f);

  await wb.xlsx.writeFile(path.join(reportsDir, 'traceability.xlsx'));
}
