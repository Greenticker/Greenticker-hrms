import React, { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { aiService, LetterDraft } from '../../services/aiService';
import { errMsg, MsgState } from '../common/ui';
import { Btn, Dialog, field, Message } from '../payroll/ui';

const TONES = ['Formal', 'Warm', 'Firm but polite', 'Celebratory', 'Neutral'];
const EXAMPLES = [
  'Warning letter for repeated late arrival in the last month',
  'Appreciation letter for completing the year-end audit early',
  'Internship completion certificate',
  'Letter confirming the employee has completed probation',
];

/** HR describes a letter in a sentence; AI drafts it with merge fields. Nothing is saved until HR saves the template. */
export const LetterDraftDialog: React.FC<{ replacing: boolean; onClose: () => void; onDraft: (d: LetterDraft) => void }> = ({ replacing, onClose, onDraft }) => {
  const [text, setText] = useState('');
  const [tone, setTone] = useState(TONES[0]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<MsgState>(null);
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      onDraft(await aiService.draftLetter(text, tone));
    } catch (err) {
      setMsg(errMsg(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title="Draft a letter with AI" subtitle="Describe the letter. AI writes it with the employee fields in place; you can edit everything before saving." onClose={onClose}
      footer={<><Btn type="button" onClick={onClose}>Cancel</Btn><Btn type="submit" form="ai-letter" tone="primary" icon={Sparkles} disabled={busy || text.trim().length < 10}>{busy ? 'Drafting…' : 'Draft letter'}</Btn></>}>
      <form id="ai-letter" onSubmit={go} className="space-y-3 text-sm">
        <Message msg={msg} />
        <label className="block">
          <span className="text-xs font-semibold text-slate-700">What should the letter say?</span>
          <textarea className={`${field} mt-1 min-h-24`} value={text} onChange={(e) => setText(e.target.value)} maxLength={1500} data-autofocus
            placeholder="e.g. Warning letter for repeated late arrival, mention the attendance policy and that it may affect the appraisal" />
        </label>
        <div className="flex flex-wrap gap-1.5">
          {EXAMPLES.map((x) => <button key={x} type="button" className="text-[11px] px-2 py-1 rounded-full border border-slate-200 bg-slate-50 hover:bg-slate-100 cursor-pointer" onClick={() => setText(x)}>{x}</button>)}
        </div>
        <label className="block">
          <span className="text-xs font-semibold text-slate-700">Tone</span>
          <select className={`${field} mt-1`} value={tone} onChange={(e) => setTone(e.target.value)}>{TONES.map((t) => <option key={t}>{t}</option>)}</select>
        </label>
        {replacing && <p className="text-xs text-amber-700">The draft replaces the letter text in the editor (not saved until you click Save).</p>}
      </form>
    </Dialog>
  );
};
