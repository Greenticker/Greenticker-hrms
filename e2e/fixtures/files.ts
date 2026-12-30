import { UploadFile } from '../api/DocumentClient';

/** In-memory files for upload tests (no binary fixtures to keep in git). */
export const files = {
  pdf(name = 'qa-document.pdf'): UploadFile {
    const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
      '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';
    return { name, mimeType: 'application/pdf', buffer: Buffer.from(pdf) };
  },
  exe(name = 'malware.exe'): UploadFile {
    return { name, mimeType: 'application/octet-stream', buffer: Buffer.from('MZ-not-really-an-exe') };
  },
  /** Just over the 4 MB upload limit. */
  oversizedPdf(name = 'too-big.pdf'): UploadFile {
    const head = Buffer.from('%PDF-1.4\n');
    return { name, mimeType: 'application/pdf', buffer: Buffer.concat([head, Buffer.alloc(4 * 1024 * 1024 + 1024, 0x20)]) };
  },
  csv(rows: string[][], name = 'employees.csv'): UploadFile {
    const text = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
    return { name, mimeType: 'text/csv', buffer: Buffer.from(text, 'utf-8') };
  },
};
