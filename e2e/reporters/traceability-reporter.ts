import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import * as fs from 'fs';
import * as path from 'path';
import { buildReport } from '../scripts/report-lib';

/** Collects every result keyed by the sheet's Test ID (the title prefix "CHR-01 | …") and writes the traceability report. */
export default class TraceabilityReporter implements Reporter {
  private rows: any[] = [];
  private started = new Date();
  constructor(private readonly opts: { outputDir?: string } = {}) {}

  onTestEnd(test: TestCase, result: TestResult): void {
    const m = /^([A-Z]+-C?\d+)\s*\|/.exec(test.title);
    const project = test.parent.project()?.name ?? '';
    const err = result.errors.map((e) => (e.message || '').replace(/\u001b\[[0-9;]*m/g, '')).join('\n').slice(0, 1500);
    this.rows.push({
      testId: m ? m[1] : 'UNMAPPED', title: test.title, project, file: path.relative(process.cwd(), test.location.file).replace(/\\/g, '/'),
      status: result.status, durationMs: result.duration, error: err,
      attachments: result.attachments.filter((a) => a.path).map((a) => ({ name: a.name, path: path.relative(process.cwd(), a.path!).replace(/\\/g, '/') })),
    });
  }

  async onEnd(result: FullResult): Promise<void> {
    const dir = path.resolve(this.opts.outputDir || 'reports');
    fs.mkdirSync(dir, { recursive: true });
    const run = { startedAt: this.started.toISOString(), finishedAt: new Date().toISOString(), status: result.status,
      baseUrl: process.env.BASE_URL, apiBaseUrl: process.env.API_BASE_URL, results: this.rows };
    fs.writeFileSync(path.join(dir, 'traceability.json'), JSON.stringify(run, null, 2));
    await buildReport(dir);
    console.log(`\nTraceability report: ${path.join(dir, 'traceability.html')} and ${path.join(dir, 'traceability.xlsx')}`);
  }
}
