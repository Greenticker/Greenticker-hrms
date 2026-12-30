import * as path from 'path';
import { buildReport } from './report-lib';

/** Re-builds reports/traceability.html and .xlsx from the last run's reports/traceability.json. */
buildReport(path.resolve(__dirname, '..', 'reports')).then(() => console.log('Report written to e2e/reports/traceability.html and traceability.xlsx'));
