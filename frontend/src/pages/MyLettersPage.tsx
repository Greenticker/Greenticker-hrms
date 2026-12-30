import React, { useEffect, useState } from 'react';
import { autopilotService, Letter } from '../services/autopilotService';
import { safeLetterHtml } from '../components/letters/LetterEditor';
import { btn, card, errMsg, Msg, MsgState, PageHeader, PRIMARY, SECONDARY } from '../components/common/ui';

const day = (s?: string) => (s ? new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

/** Prints the letter on its own, without the app around it. */
function printLetter(l: Letter) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc) return;
  doc.open();
  doc.write('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>');
  doc.close();
  doc.title = l.subject;
  const style = doc.createElement('style');
  style.textContent = 'body{font-family:Georgia,serif;font-size:12pt;line-height:1.5;margin:2cm;color:#111}table{border-collapse:collapse}td,th{border:1px solid #999;padding:4px 8px}';
  doc.head.appendChild(style);
  doc.body.innerHTML = safeLetterHtml(l.content);
  frame.contentWindow?.focus();
  frame.contentWindow?.print();
  setTimeout(() => frame.remove(), 1000);
}

/** Letters HR has issued to the signed-in employee (confirmation, increment, experience, relieving ...). */
export const MyLettersPage: React.FC = () => {
  const [letters, setLetters] = useState<Letter[] | null>(null);
  const [open, setOpen] = useState<Letter | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);

  useEffect(() => {
    autopilotService.myLetters().then((r) => { setLetters(r.letters); setOpen(r.letters[0] || null); }).catch((e) => { setLetters([]); setMsg(errMsg(e)); });
  }, []);

  return (
    <div className="space-y-4">
      <PageHeader title="My Letters" subtitle="Letters HR has issued to you. Each one was also emailed to you." />
      <Msg msg={msg} />
      {letters === null ? <p className="text-sm text-slate-500">Loading…</p> : letters.length === 0 ? (
        <div className={card}><p className="text-sm text-slate-600">No letters have been issued to you yet. When HR issues one, it appears here and in your email.</p></div>
      ) : (
        <div className="grid lg:grid-cols-[18rem_1fr] gap-4">
          <ul className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 self-start" aria-label="Your letters">
            {letters.map((l) => (
              <li key={l._id}>
                <button onClick={() => setOpen(l)} aria-current={open?._id === l._id}
                  className={`w-full text-left px-4 py-3 text-sm ${open?._id === l._id ? 'bg-primary-subtle' : 'hover:bg-slate-50'}`}>
                  <span className="font-semibold text-slate-800 block">{l.kindLabel}</span>
                  <span className="text-xs text-slate-500">Issued {day(l.issuedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
          {open && (
            <article className={card}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-bold text-slate-900">{open.subject}</h2>
                  <p className="text-xs text-slate-500">{open.kindLabel} · issued {day(open.issuedAt)}{open.sentTo ? ` · emailed to ${open.sentTo}` : ''}</p>
                </div>
                <div className="flex gap-2">
                  <button className={btn(SECONDARY)} onClick={() => printLetter(open)}>Print</button>
                  <button className={btn(PRIMARY)} onClick={() => printLetter(open)} title="Choose 'Save as PDF' as the printer">Save as PDF</button>
                </div>
              </div>
              <div className="border-t border-slate-100 pt-4 text-sm leading-relaxed text-slate-800 [&_p]:my-2 [&_h1]:text-lg [&_h1]:font-bold [&_h2]:text-base [&_h2]:font-bold [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_table]:border-collapse [&_table]:my-2 [&_td]:border [&_td]:border-slate-300 [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-slate-300 [&_th]:px-2 [&_th]:py-1"
                dangerouslySetInnerHTML={{ __html: safeLetterHtml(open.content) }} />
            </article>
          )}
        </div>
      )}
    </div>
  );
};
