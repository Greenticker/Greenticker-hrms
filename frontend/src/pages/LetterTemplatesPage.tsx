import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { letterTemplateService } from '../services/letterTemplateService';
import { employeeService } from '../services/employeeService';
import { Employee } from '../types/employee';
import { GalleryLetterTemplate, LetterTemplate, LetterTemplateCategory } from '../types/letterTemplates';
import { Mail, Eye, Printer, Save, Trash2, Loader2, CopyPlus, FileText, X, Plus, Sparkles } from 'lucide-react';
import { LetterEditor, LETTER_FIELDS, fieldLabel } from '../components/letters/LetterEditor';
import { canWrite } from '../utils/access';
import { LetterDraftDialog } from '../components/ai/LetterDraftDialog';
import { aiService } from '../services/aiService';
import { useStickyState } from '../utils/useStickyState';

type TabId = 'templates' | 'gallery';

const CATEGORIES: LetterTemplateCategory[] = [
  'OFFER',
  'APPOINTMENT',
  'CONFIRMATION',
  'PROMOTION',
  'INCREMENT',
  'REDESIGNATION',
  'DEPARTMENT_TRANSFER',
  'LOCATION_TRANSFER',
  'PROBATION_EXTENSION',
  'ADDRESS_PROOF',
  'EXPERIENCE',
  'RELIEVING',
  'TERMINATION',
  'OTHER',
];

const categoryLabel = (c: string) =>
  c
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

/** Opens the merged letter in a new window and prints just the letter. */
function printLetter(title: string, html: string) {
  const win = window.open('', '_blank', 'width=900,height=1000');
  if (!win) return;
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${html}</body></html>`);
  win.document.close();
  win.focus();
  win.print();
}

interface PreviewState {
  title: string;
  /** Gallery key or organisation template id that the preview was generated from. */
  source: { kind: 'gallery'; key: string } | { kind: 'template'; id: string };
  content: string;
}

export const LetterTemplatesPage: React.FC = () => {
  const { user } = useAuth();
  // Add / edit / delete follow the role matrix (Core HR: read & write)
  const isAdmin = canWrite(user?.role, 'core_hr');

  const [tab, setTab] = useStickyState<TabId>('letters.tab', 'templates');
  const [templates, setTemplates] = useState<LetterTemplate[]>([]);
  const [gallery, setGallery] = useState<GalleryLetterTemplate[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [active, setActive] = useState<LetterTemplate | null>(null);
  // the saved copy of the open template, to tell whether there are unsaved changes
  const [savedCopy, setSavedCopy] = useState<LetterTemplate | null>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const dirty = !!active && !!savedCopy && (['title', 'category', 'subject', 'content'] as const).some((k) => active[k] !== savedCopy[k]);
  const open = (t: LetterTemplate | null) => { setActive(t ? { ...t } : null); setSavedCopy(t ? { ...t } : null); };
  const leaveOk = () => !dirty || window.confirm('You have unsaved changes to this letter. Discard them?');
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [previewEmployeeId, setPreviewEmployeeId] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [aiOn, setAiOn] = useState(false);
  const [drafting, setDrafting] = useState(false);
  useEffect(() => { aiService.available().then(setAiOn); }, []);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(''), 3000);
  };

  const loadTemplates = async (selectId?: string) => {
    const res = await letterTemplateService.getTemplates();
    setTemplates(res.templates);
    const next = res.templates.find((t) => t._id === (selectId ?? active?._id)) ?? res.templates[0] ?? null;
    open(next);
  };

  useEffect(() => {
    const init = async () => {
      setLoading(true);
      try {
        const [, galleryRes] = await Promise.all([loadTemplates(), letterTemplateService.getGallery()]);
        setGallery(galleryRes.templates);
      } catch (err: any) {
        setError(err.message || 'Failed to load letter templates.');
      } finally {
        setLoading(false);
      }
      // Employee picker for previews; roles without directory access just preview with sample data.
      try {
        const res = await employeeService.getEmployees();
        setEmployees(res.employees);
      } catch {
        setEmployees([]);
      }
    };
    init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchPreview = async (source: PreviewState['source'], employeeId: string) => {
    setPreviewLoading(true);
    setError('');
    try {
      const res =
        source.kind === 'gallery'
          ? await letterTemplateService.previewGalleryTemplate(source.key, employeeId || undefined)
          : await letterTemplateService.previewTemplate(source.id, employeeId || undefined);
      setPreview({ title: res.title, source, content: res.content });
    } catch (err: any) {
      setError(err.message || 'Failed to generate preview.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const openPreview = (source: PreviewState['source']) => fetchPreview(source, previewEmployeeId);

  const handleUseGalleryTemplate = async (key: string) => {
    setSaving(true);
    setError('');
    try {
      const res = await letterTemplateService.useGalleryTemplate(key);
      await loadTemplates(res.template._id);
      setPreview(null);
      setTab('templates');
      flash(`"${res.template.title}" added to your letter templates.`);
    } catch (err: any) {
      setError(err.message || 'Failed to add template.');
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (): Promise<boolean> => {
    if (!active) return false;
    setSaving(true);
    setError('');
    try {
      const { title, category, subject, content } = active;
      await letterTemplateService.updateTemplate(active._id, { title, category, subject, content });
      await loadTemplates(active._id);
      flash('Letter template saved.');
      return true;
    } catch (err: any) {
      setError(err.message || 'Failed to save template.');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!active || !window.confirm(`Delete "${active.title}"? This cannot be undone.`)) return;
    setSaving(true);
    setError('');
    try {
      await letterTemplateService.deleteTemplate(active._id);
      open(null);
      await loadTemplates('');
      flash('Letter template deleted.');
    } catch (err: any) {
      setError(err.message || 'Failed to delete template.');
    } finally {
      setSaving(false);
    }
  };

  const handleNew = async () => {
    if (!leaveOk()) return;
    setSaving(true);
    setError('');
    try {
      const res = await letterTemplateService.createTemplate({
        title: 'New letter', category: 'OTHER', subject: 'Letter for {{employee_name}}',
        content: '<p>{{letter_date}}</p><p>Dear {{employee_first_name}},</p><p>Write your letter here.</p><p>Sincerely,</p><p><strong>[Authorised Signatory]</strong><br>Human Resources<br>{{company_name}}</p>',
      });
      await loadTemplates(res.template._id);
      flash('New letter created. Give it a name, write it, and save.');
    } catch (err: any) {
      setError(err.message || 'Failed to create the letter.');
    } finally {
      setSaving(false);
    }
  };

  /** Puts an employee detail into the subject where the cursor is. */
  const insertSubjectField = (token: string) => {
    if (!active || !token) return;
    const el = subjectRef.current;
    const at = el?.selectionStart ?? active.subject.length;
    const end = el?.selectionEnd ?? at;
    setActive({ ...active, subject: `${active.subject.slice(0, at)}{{${token}}}${active.subject.slice(end)}` });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-primary text-white p-6 rounded-2xl border border-accent/30 shadow-xs">
        <h1 className="text-2xl font-bold tracking-tight text-white">Letter Templates</h1>
        <p className="text-xs text-slate-300 mt-1">
          Generate offer, appointment, transfer, relieving and other HR letters with employee data merged in
        </p>
      </div>

      {/* Tabs */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs px-4 flex gap-6">
        {([
          { id: 'templates', label: 'Letter Template' },
          { id: 'gallery', label: 'Template Gallery' },
        ] as { id: TabId; label: string }[]).map((t) => (
          <button
            key={t.id}
            onClick={() => { if (t.id === tab || leaveOk()) { if (dirty && savedCopy) setActive({ ...savedCopy }); setTab(t.id); } }}
            className={`py-3 text-xs font-semibold border-b-2 transition-all cursor-pointer ${
              tab === t.id ? 'border-accent text-primary' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">{error}</div>}
      {notice && <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-700">{notice}</div>}

      {loading ? (
        <div className="py-12 text-center text-xs text-slate-400">Loading letter templates...</div>
      ) : tab === 'gallery' ? (
        /* Template Gallery */
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {gallery.map((g) => (
            <div key={g.key} className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs hover:border-slate-300 transition-all">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 shrink-0 rounded-lg bg-slate-100 text-primary flex items-center justify-center">
                    <Mail className="w-4 h-4" />
                  </span>
                  <h3 className="text-sm font-semibold text-slate-900 truncate">{g.title}</h3>
                </div>
                <button
                  onClick={() => openPreview({ kind: 'gallery', key: g.key })}
                  className="shrink-0 text-xs font-semibold text-accent hover:text-primary-hover cursor-pointer"
                >
                  Preview Template
                </button>
              </div>
              <p className="text-xs text-slate-500 mt-3 leading-relaxed">{g.description}</p>
            </div>
          ))}
        </div>
      ) : (
        /* Organisation letter templates */
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-slate-700">Your Templates ({templates.length})</h4>
              {isAdmin && (
                <button type="button" onClick={handleNew} disabled={saving}
                  className="px-2.5 py-1 text-xs font-semibold text-primary bg-white border border-slate-200 rounded-lg hover:bg-slate-50 flex items-center gap-1 cursor-pointer">
                  <Plus className="w-3.5 h-3.5" /> New letter
                </button>
              )}
            </div>
            {templates.length === 0 && (
              <div className="p-4 text-xs text-slate-500 bg-white rounded-xl border border-slate-200">
                No letter templates yet.{' '}
                <button onClick={() => setTab('gallery')} className="font-semibold text-accent cursor-pointer">
                  Browse the Template Gallery
                </button>{' '}
                to add one.
              </div>
            )}
            {templates.map((t) => (
              <button
                key={t._id}
                onClick={() => { if (active?._id !== t._id && leaveOk()) open(t); }}
                className={`w-full text-left p-3 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                  active?._id === t._id ? 'bg-primary text-white border-primary' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <p className="font-bold">{t.title}</p>
                <p className={`text-[10px] ${active?._id === t._id ? 'text-slate-200' : 'text-slate-400'}`}>{categoryLabel(t.category)}</p>
              </button>
            ))}
          </div>

          <div className="lg:col-span-2">
            {active ? (
              <div className="space-y-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Template Title</label>
                    <input
                      type="text"
                      value={active.title}
                      disabled={!isAdmin}
                      onChange={(e) => setActive({ ...active, title: e.target.value })}
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Category</label>
                    <select
                      value={active.category}
                      disabled={!isAdmin}
                      onChange={(e) => setActive({ ...active, category: e.target.value as LetterTemplateCategory })}
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-accent"
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {categoryLabel(c)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="lt-subject" className="block text-xs font-semibold text-slate-700 mb-1">E-mail Subject</label>
                  <div className="flex gap-2">
                    <input
                      id="lt-subject"
                      ref={subjectRef}
                      type="text"
                      value={active.subject}
                      disabled={!isAdmin}
                      onChange={(e) => setActive({ ...active, subject: e.target.value })}
                      className="flex-1 min-w-0 px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-accent"
                    />
                    {isAdmin && (
                      <select value="" onChange={(e) => insertSubjectField(e.target.value)} aria-label="Add an employee detail to the subject"
                        className="w-44 px-2 py-2 text-xs border border-slate-200 rounded-xl bg-white cursor-pointer">
                        <option value="">+ Employee detail</option>
                        {LETTER_FIELDS.map((f) => <option key={f.token} value={f.token}>{f.label}</option>)}
                      </select>
                    )}
                  </div>
                  {/\{\{/.test(active.subject) && (
                    <p className="mt-1 text-[11px] text-slate-500">
                      Reads as:{' '}
                      {active.subject.split(/(\{\{\s*[a-z0-9_]+\s*\}\})/i).map((part, i) => {
                        const m = part.match(/^\{\{\s*([a-z0-9_]+)\s*\}\}$/i);
                        return m ? <span key={i} className="lt-field">{fieldLabel(m[1].toLowerCase())}</span> : <span key={i}>{part}</span>;
                      })}
                    </p>
                  )}
                </div>

                <div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
                    <span className="flex items-center gap-2 text-xs font-semibold text-slate-700">Letter
                      {isAdmin && aiOn && (
                        <button type="button" onClick={() => setDrafting(true)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-600 hover:bg-violet-700 text-white text-[11px] font-semibold cursor-pointer">
                          <Sparkles className="w-3 h-3" aria-hidden="true" /> Draft with AI
                        </button>
                      )}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      <span className="lt-field">Blue fields</span> are filled in from the employee's record. Text in <b>[square brackets]</b> is filled in by hand.
                    </span>
                  </div>
                  {drafting && (
                    <LetterDraftDialog replacing={!!active.content.trim()} onClose={() => setDrafting(false)}
                      onDraft={(d) => {
                        setActive((a) => (a ? { ...a, content: d.html, title: !a.title || a.title === 'New letter' ? d.title || a.title : a.title } : a));
                        setDrafting(false);
                        flash(`Draft ready. Read it through, fill any [blanks], and save.${d.unknownFields.length ? ` Unknown fields were turned into blanks: ${d.unknownFields.join(', ')}.` : ''}`);
                      }} />
                  )}
                  <LetterEditor docKey={active._id} value={active.content} readOnly={!isAdmin} onChange={(content) => setActive((a) => (a ? { ...a, content } : a))}
                    onLoad={(content) => {
                      setActive((a) => (a ? { ...a, content } : a));
                      setSavedCopy((s) => (s ? { ...s, content } : s));
                    }} />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <button
                    type="button"
                    onClick={async () => { if (dirty && isAdmin && !(await handleSave())) return; openPreview({ kind: 'template', id: active._id }); }}
                    className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" /> {dirty ? 'Save and preview' : 'Preview with an employee'}
                  </button>
                  {isAdmin && (
                    <div className="flex items-center gap-2">
                      {dirty && <span className="text-[11px] font-semibold text-amber-700">Unsaved changes</span>}
                      {dirty && (
                        <button type="button" onClick={() => savedCopy && setActive({ ...savedCopy })}
                          className="px-3 py-1.5 text-slate-600 hover:bg-slate-100 text-xs font-semibold rounded-xl cursor-pointer">
                          Discard
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleDelete}
                        disabled={saving}
                        className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold rounded-xl flex items-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Delete
                      </button>
                      <button
                        type="button"
                        onClick={handleSave}
                        disabled={saving}
                        className="px-4 py-1.5 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-xl shadow-xs flex items-center gap-1.5 cursor-pointer"
                      >
                        {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save Template
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              templates.length > 0 && (
                <div className="p-8 text-center text-xs text-slate-400 bg-white rounded-2xl border border-slate-200">
                  <FileText className="w-6 h-6 mx-auto mb-2 text-slate-300" />
                  Select a template to view or edit.
                </div>
              )
            )}
          </div>
        </div>
      )}

      {/* Preview Modal */}
      {preview && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-2xl border border-slate-100 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <h3 className="text-sm font-bold text-slate-900">{preview.title}</h3>
              <div className="flex items-center gap-2">
                {preview.source.kind === 'gallery' && isAdmin && (
                  <button
                    onClick={() => handleUseGalleryTemplate((preview.source as { key: string }).key)}
                    disabled={saving}
                    className="px-3 py-1 bg-primary hover:bg-primary-hover text-white text-xs font-semibold rounded-lg flex items-center gap-1 cursor-pointer"
                  >
                    {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CopyPlus className="w-3.5 h-3.5" />} Use this Template
                  </button>
                )}
                <button
                  onClick={() => printLetter(preview.title, preview.content)}
                  className="px-3 py-1 bg-primary text-white text-xs font-semibold rounded-lg flex items-center gap-1 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" /> Print / PDF
                </button>
                <button onClick={() => setPreview(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer" aria-label="Close preview">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {employees.length > 0 && (
              <div className="flex items-center gap-2">
                <label className="text-xs font-semibold text-slate-600">Fill in details of:</label>
                <select
                  value={previewEmployeeId}
                  onChange={(e) => {
                    setPreviewEmployeeId(e.target.value);
                    fetchPreview(preview.source, e.target.value);
                  }}
                  className="px-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-accent"
                >
                  <option value="">Sample employee</option>
                  {employees.map((emp) => (
                    <option key={emp._id} value={emp._id}>
                      {emp.firstName} {emp.lastName} ({emp.employeeCode})
                    </option>
                  ))}
                </select>
                {previewLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
              </div>
            )}

            <div className="letter-page p-6 bg-white border border-slate-200 rounded-xl" dangerouslySetInnerHTML={{ __html: preview.content }} />
          </div>
        </div>
      )}
    </div>
  );
};
