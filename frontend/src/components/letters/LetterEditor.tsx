import React, { useEffect, useRef, useState } from 'react';
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, ChevronDown, Code2, Eraser, IndentDecrease, IndentIncrease, Italic, List,
  ListOrdered, Minus, PenLine, Redo2, Table2, Underline, Undo2, UserRound,
} from 'lucide-react';

/**
 * A Word-style editor for letter templates. People see formatted text and coloured "field" chips
 * (Employee name, Joining date ...) instead of HTML and {{tokens}}; what is saved is still the same
 * HTML with {{tokens}}, so the server merges letters exactly as before.
 */

export interface LetterField { token: string; label: string; group: 'Employee' | 'Company' | 'Letter' }

export const LETTER_FIELDS: LetterField[] = [
  { token: 'employee_name', label: 'Employee full name', group: 'Employee' },
  { token: 'employee_first_name', label: 'Employee first name', group: 'Employee' },
  { token: 'employee_code', label: 'Employee code', group: 'Employee' },
  { token: 'designation', label: 'Designation', group: 'Employee' },
  { token: 'department', label: 'Department', group: 'Employee' },
  { token: 'location', label: 'Work location', group: 'Employee' },
  { token: 'joining_date', label: 'Joining date', group: 'Employee' },
  { token: 'probation_end_date', label: 'Probation end date', group: 'Employee' },
  { token: 'reporting_manager', label: 'Reporting manager', group: 'Employee' },
  { token: 'employee_address', label: 'Employee address', group: 'Employee' },
  { token: 'salary', label: 'Annual salary (CTC)', group: 'Employee' },
  { token: 'company_name', label: 'Company name', group: 'Company' },
  { token: 'company_address', label: 'Company address', group: 'Company' },
  { token: 'letter_date', label: "Today's date", group: 'Letter' },
];
const LABEL = Object.fromEntries(LETTER_FIELDS.map((f) => [f.token, f.label]));
export const fieldLabel = (token: string) => LABEL[token] || token.replace(/_/g, ' ');

// ------------------------------------------------------------------ HTML in and out

const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'SVG', 'MATH', 'TITLE']);
const PASTE_TAGS = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'H1', 'H2', 'H3', 'H4', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'DIV', 'SPAN', 'HR', 'BLOCKQUOTE']);

/** Removes anything that could run code; for pasted text also drops Word's extra markup and styling. */
function clean(root: HTMLElement, pasted: boolean) {
  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      if (DROP_TAGS.has(child.tagName)) { child.remove(); continue; }
      for (const attr of Array.from(child.attributes)) {
        const n = attr.name.toLowerCase();
        const v = attr.value.toLowerCase();
        const unsafe = n.startsWith('on') || /^\s*(javascript|vbscript|data):/.test(v) || (n === 'style' && /expression\(|url\(/.test(v));
        const extra = pasted && !(n === 'style' && /text-align|font-weight/.test(v)) && n !== 'colspan' && n !== 'rowspan';
        if (unsafe || (extra && n !== 'data-field')) child.removeAttribute(attr.name);
      }
      if (pasted && child.getAttribute('style')) {
        const kept = (child.getAttribute('style') || '').split(';').filter((s) => /^\s*(text-align|font-weight)/i.test(s)).join(';');
        if (kept) child.setAttribute('style', kept); else child.removeAttribute('style');
      }
      walk(child);
      if (pasted && !PASTE_TAGS.has(child.tagName)) child.replaceWith(...Array.from(child.childNodes)); // keep the text, lose the tag
    }
  };
  walk(root);
  if (pasted) root.innerHTML = root.innerHTML.replace(/<!--[\s\S]*?-->/g, '');
}

const chip = (token: string) =>
  `<span data-field="${token}" contenteditable="false" class="lt-field">${fieldLabel(token)}</span>`;

/** Stored HTML ({{tokens}}) -> what the editor shows (chips). */
function toEditor(html: string): string {
  const box = document.createElement('div');
  box.innerHTML = html || '';
  clean(box, false);
  return box.innerHTML.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_, t) => chip(t.toLowerCase()));
}

/** A merged letter, safe to show read-only (anything that could run code removed). */
export function safeLetterHtml(html: string): string {
  const box = document.createElement('div');
  box.innerHTML = html || '';
  clean(box, false);
  return box.innerHTML;
}

/** What the editor shows -> stored HTML. */
function fromEditor(el: HTMLElement): string {
  const box = el.cloneNode(true) as HTMLElement;
  box.querySelectorAll('[data-field]').forEach((s) => s.replaceWith(document.createTextNode(`{{${s.getAttribute('data-field')}}}`)));
  const html = box.innerHTML.trim();
  return html === '<br>' ? '' : html;
}

// ------------------------------------------------------------------ editor

const BLOCKS = [
  { tag: 'P', label: 'Normal text' },
  { tag: 'H1', label: 'Title' },
  { tag: 'H2', label: 'Heading' },
  { tag: 'H3', label: 'Small heading' },
];

interface Props {
  /** Changing the key (e.g. the template id) loads new content */
  docKey: string;
  value: string;
  onChange: (html: string) => void;
  /** Called once per newly opened document with its content as the editor will save it (tidied
   *  markup), so the page can treat that as the saved version instead of flagging a change. */
  onLoad?: (html: string) => void;
  readOnly?: boolean;
}

export const LetterEditor: React.FC<Props> = ({ docKey, value, onChange, onLoad, readOnly }) => {
  const ref = useRef<HTMLDivElement>(null);
  const saved = useRef<Range | null>(null);
  const emitted = useRef<string>('');
  const [showCode, setShowCode] = useState(false);
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const [state, setState] = useState({ block: 'P', bold: false, italic: false, underline: false, align: 'left', ul: false, ol: false });

  // load content when the template changes, or when it changes from outside (code view, reset)
  useEffect(() => {
    if (!ref.current || showCode) return;
    const fresh = ref.current.dataset.doc !== docKey;
    if (value !== emitted.current || fresh) {
      ref.current.innerHTML = toEditor(value);
      ref.current.dataset.doc = docKey;
      const tidy = fromEditor(ref.current);
      emitted.current = tidy;
      if (fresh && tidy !== value) onLoad?.(tidy);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey, value, showCode]);

  const emit = () => {
    if (!ref.current) return;
    const html = fromEditor(ref.current);
    emitted.current = html;
    if (html !== value) onChange(html);
  };

  const inEditor = (n: Node | null) => !!n && !!ref.current && ref.current.contains(n);
  const refresh = () => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !inEditor(sel.anchorNode)) return;
    saved.current = sel.getRangeAt(0).cloneRange();
    const block = String(document.queryCommandValue('formatBlock') || 'p').toUpperCase().replace(/[<>]/g, '');
    setState({
      block: BLOCKS.some((b) => b.tag === block) ? block : 'P',
      bold: document.queryCommandState('bold'),
      italic: document.queryCommandState('italic'),
      underline: document.queryCommandState('underline'),
      align: document.queryCommandState('justifyCenter') ? 'center' : document.queryCommandState('justifyRight') ? 'right'
        : document.queryCommandState('justifyFull') ? 'justify' : 'left',
      ul: document.queryCommandState('insertUnorderedList'),
      ol: document.queryCommandState('insertOrderedList'),
    });
  };
  useEffect(() => {
    document.addEventListener('selectionchange', refresh);
    return () => document.removeEventListener('selectionchange', refresh);
  });

  /** Put the cursor back where it was before a toolbar button or menu took focus. */
  const restore = () => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return;
    if (saved.current && inEditor(saved.current.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(saved.current);
    } else if (!sel.rangeCount || !inEditor(sel.anchorNode)) {
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  };

  const run = (cmd: string, arg?: string) => {
    restore();
    document.execCommand(cmd, false, arg);
    emit();
    refresh();
  };
  const insertHtml = (html: string) => run('insertHTML', html);

  const insertField = (token: string) => {
    insertHtml(`${chip(token)}&nbsp;`);
    setFieldsOpen(false);
  };
  const insertBlank = () => {
    const what = window.prompt('What should be filled in by hand? (for example: Joining bonus amount)', 'Details');
    if (what === null) return;
    insertHtml(`<strong>[${(what.trim() || 'Details').replace(/[<>[\]]/g, '')}]</strong>&nbsp;`);
  };
  const insertTable = () => {
    const rows = Number(window.prompt('How many rows?', '3'));
    const cols = Number(window.prompt('How many columns?', '2'));
    if (!(rows > 0 && cols > 0 && rows <= 30 && cols <= 8)) return;
    const cell = '<td style="border:1px solid #cbd5e1;padding:6px 8px;">&nbsp;</td>';
    insertHtml(`<table style="border-collapse:collapse;width:100%;margin:8px 0;"><tbody>${`<tr>${cell.repeat(cols)}</tr>`.repeat(rows)}</tbody></table><p><br></p>`);
  };

  const onPaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const html = e.clipboardData.getData('text/html');
    if (html) {
      const box = document.createElement('div');
      box.innerHTML = html.replace(/<o:p>|<\/o:p>/g, '');
      clean(box, true);
      document.execCommand('insertHTML', false, box.innerHTML);
    } else {
      const text = e.clipboardData.getData('text/plain');
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const paras = text.split(/\r?\n\r?\n/).map((p) => `<p>${esc(p).replace(/\r?\n/g, '<br>')}</p>`).join('');
      document.execCommand('insertHTML', false, paras);
    }
    emit();
  };

  // a click on a chip selects it, so Delete / Backspace removes the whole field
  const onClick = (e: React.MouseEvent) => {
    const chipEl = (e.target as HTMLElement).closest('[data-field]');
    if (!chipEl || readOnly) return;
    const r = document.createRange();
    r.selectNode(chipEl);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
  };

  const Tool: React.FC<{ label: string; on?: boolean; onClick: () => void; children: React.ReactNode }> = ({ label, on, onClick: act, children }) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      onMouseDown={(e) => e.preventDefault()}
      onClick={act}
      className={`h-8 min-w-8 px-1.5 grid place-items-center rounded-md text-slate-700 cursor-pointer transition-colors ${on ? 'bg-primary-subtle text-primary ring-1 ring-primary/20' : 'hover:bg-slate-100'}`}
    >
      {children}
    </button>
  );
  const Sep = () => <span className="w-px h-6 bg-slate-200 mx-1" aria-hidden />;
  const groups = (['Employee', 'Company', 'Letter'] as const).map((g) => ({ g, items: LETTER_FIELDS.filter((f) => f.group === g) }));

  if (showCode) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
          <span>Code view, for people who know HTML. Fields are written as {'{{field_name}}'}.</span>
          <button type="button" className="font-semibold text-primary hover:underline cursor-pointer" onClick={() => setShowCode(false)}>Back to the normal editor</button>
        </div>
        <textarea
          value={value}
          readOnly={readOnly}
          onChange={(e) => onChange(e.target.value)}
          rows={20}
          aria-label="Letter HTML"
          className="w-full px-3 py-2 text-[11px] font-mono border border-slate-200 rounded-xl bg-white read-only:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-accent"
        />
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 overflow-hidden bg-slate-100">
      {!readOnly && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-0.5 bg-white border-b border-slate-200 px-2 py-1.5" role="toolbar" aria-label="Formatting">
          <Tool label="Undo" onClick={() => run('undo')}><Undo2 className="w-4 h-4" /></Tool>
          <Tool label="Redo" onClick={() => run('redo')}><Redo2 className="w-4 h-4" /></Tool>
          <Sep />
          <select
            aria-label="Text style"
            value={state.block}
            onMouseDown={() => refresh()}
            onChange={(e) => run('formatBlock', `<${e.target.value.toLowerCase()}>`)}
            className="h-8 px-2 text-xs border border-slate-200 rounded-md bg-white cursor-pointer"
          >
            {BLOCKS.map((b) => <option key={b.tag} value={b.tag}>{b.label}</option>)}
          </select>
          <Sep />
          <Tool label="Bold" on={state.bold} onClick={() => run('bold')}><Bold className="w-4 h-4" /></Tool>
          <Tool label="Italic" on={state.italic} onClick={() => run('italic')}><Italic className="w-4 h-4" /></Tool>
          <Tool label="Underline" on={state.underline} onClick={() => run('underline')}><Underline className="w-4 h-4" /></Tool>
          <Sep />
          <Tool label="Align left" on={state.align === 'left'} onClick={() => run('justifyLeft')}><AlignLeft className="w-4 h-4" /></Tool>
          <Tool label="Centre" on={state.align === 'center'} onClick={() => run('justifyCenter')}><AlignCenter className="w-4 h-4" /></Tool>
          <Tool label="Align right" on={state.align === 'right'} onClick={() => run('justifyRight')}><AlignRight className="w-4 h-4" /></Tool>
          <Tool label="Justify" on={state.align === 'justify'} onClick={() => run('justifyFull')}><AlignJustify className="w-4 h-4" /></Tool>
          <Sep />
          <Tool label="Bulleted list" on={state.ul} onClick={() => run('insertUnorderedList')}><List className="w-4 h-4" /></Tool>
          <Tool label="Numbered list" on={state.ol} onClick={() => run('insertOrderedList')}><ListOrdered className="w-4 h-4" /></Tool>
          <Tool label="Decrease indent" onClick={() => run('outdent')}><IndentDecrease className="w-4 h-4" /></Tool>
          <Tool label="Increase indent" onClick={() => run('indent')}><IndentIncrease className="w-4 h-4" /></Tool>
          <Sep />
          <Tool label="Insert table" onClick={insertTable}><Table2 className="w-4 h-4" /></Tool>
          <Tool label="Insert divider line" onClick={() => run('insertHorizontalRule')}><Minus className="w-4 h-4" /></Tool>
          <Tool label="Clear formatting" onClick={() => run('removeFormat')}><Eraser className="w-4 h-4" /></Tool>
          <Sep />
          <div className="relative">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setFieldsOpen((o) => !o)}
              aria-expanded={fieldsOpen}
              className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md bg-sky-50 text-sky-800 text-xs font-semibold ring-1 ring-sky-200 hover:bg-sky-100 cursor-pointer"
            >
              <UserRound className="w-3.5 h-3.5" /> Insert employee detail <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {fieldsOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setFieldsOpen(false)} aria-hidden />
                <div role="menu" className="absolute left-0 top-9 z-20 w-64 max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg p-1.5">
                  {groups.map(({ g, items }) => (
                    <div key={g}>
                      <p className="px-2 pt-2 pb-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">{g}</p>
                      {items.map((f) => (
                        <button key={f.token} role="menuitem" type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insertField(f.token)}
                          className="w-full text-left px-2 py-1.5 rounded-md text-xs text-slate-700 hover:bg-sky-50 cursor-pointer">
                          {f.label}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={insertBlank}
            title="Adds a [blank] you fill in by hand before sending the letter"
            className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <PenLine className="w-3.5 h-3.5" /> Fill-in blank
          </button>
          <span className="ml-auto" />
          <button type="button" onClick={() => setShowCode(true)} title="Edit the HTML code (advanced)"
            className="h-8 px-2 inline-flex items-center gap-1 rounded-md text-[11px] text-slate-500 hover:bg-slate-100 cursor-pointer">
            <Code2 className="w-3.5 h-3.5" /> Code
          </button>
        </div>
      )}
      <div className="p-4 sm:p-6 max-h-[70vh] overflow-y-auto">
        <div
          ref={ref}
          className="letter-page mx-auto max-w-[794px] min-h-[600px] bg-white shadow-sm ring-1 ring-slate-200 rounded-sm px-8 sm:px-14 py-10 focus:outline-none"
          contentEditable={!readOnly}
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label="Letter"
          onInput={emit}
          onBlur={emit}
          onPaste={onPaste}
          onClick={onClick}
          onKeyUp={refresh}
          onMouseUp={refresh}
        />
      </div>
    </div>
  );
};

export default LetterEditor;
