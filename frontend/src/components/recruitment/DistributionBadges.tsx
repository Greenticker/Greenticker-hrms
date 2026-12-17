import React, { useEffect, useRef, useState } from 'react';
import {
  Loader2, CheckCircle2, Rss, ClipboardList, AlertTriangle, RefreshCw, ExternalLink, Copy, Check,
} from 'lucide-react';
import { recruitmentService } from '../../services/recruitmentService';
import { JobBoardStatus, JobBoardStatusValue } from '../../types/modules';

const BOARD_LABELS: Record<string, string> = { linkedin: 'LinkedIn', indeed: 'Indeed', naukri: 'Naukri' };

const STATUS_META: Record<JobBoardStatusValue, { label: string; cls: string; Icon: React.ElementType }> = {
  pending: { label: 'Publishing…', cls: 'bg-slate-100 text-slate-600', Icon: Loader2 },
  published: { label: 'Published', cls: 'bg-emerald-100 text-emerald-800', Icon: CheckCircle2 },
  feed_updated: { label: 'In feed', cls: 'bg-sky-100 text-sky-800', Icon: Rss },
  manual_required: { label: 'Manual', cls: 'bg-amber-100 text-amber-900', Icon: ClipboardList },
  failed: { label: 'Failed', cls: 'bg-rose-100 text-rose-800', Icon: AlertTriangle },
};

interface Props {
  jobId: string;
  distribution?: Record<string, JobBoardStatus>;
  canManage: boolean;
  onChange?: (dist: Record<string, JobBoardStatus>) => void;
}

export const DistributionBadges: React.FC<Props> = ({ jobId, distribution, canManage, onChange }) => {
  const [dist, setDist] = useState<Record<string, JobBoardStatus>>(distribution || {});
  const [busyBoard, setBusyBoard] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => setDist(distribution || {}), [distribution]);

  // While any board is still publishing, poll the backend until it settles.
  useEffect(() => {
    const anyPending = Object.values(dist).some((d) => d.status === 'pending');
    if (!anyPending) return;
    pollRef.current = setTimeout(async () => {
      try {
        const res = await recruitmentService.getJobDistribution(jobId);
        setDist(res.distribution);
        onChange?.(res.distribution);
      } catch {
        /* ignore transient poll errors */
      }
    }, 3000);
    return () => {
      if (pollRef.current) clearTimeout(pollRef.current);
    };
  }, [dist, jobId, onChange]);

  const boards = Object.keys(dist);
  if (boards.length === 0) return null;

  const retry = async (board: string) => {
    setBusyBoard(board);
    setNote(null);
    try {
      const res = await recruitmentService.retryDistribution(jobId, board);
      setDist(res.distribution);
      onChange?.(res.distribution);
    } catch (err: any) {
      setNote(err?.message || 'Retry failed.');
    } finally {
      setBusyBoard(null);
    }
  };

  const copyPayload = async (board: string) => {
    setBusyBoard(board);
    setNote(null);
    try {
      const res = await recruitmentService.getDistributionPayload(jobId, board);
      await navigator.clipboard.writeText(JSON.stringify(res.payload, null, 2));
      setCopied(board);
      setTimeout(() => setCopied((c) => (c === board ? null : c)), 2000);
    } catch (err: any) {
      setNote(err?.message || 'Could not copy the payload.');
    } finally {
      setBusyBoard(null);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Job boards</span>
        {boards.map((board) => {
          const d = dist[board];
          const meta = STATUS_META[d.status] || STATUS_META.pending;
          const Icon = meta.Icon;
          return (
            <span key={board} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${meta.cls}`}>
              <Icon className={`w-3 h-3 ${d.status === 'pending' ? 'animate-spin' : ''}`} />
              {BOARD_LABELS[board] || board}: {meta.label}
              {d.externalUrl && (
                <a href={d.externalUrl} target="_blank" rel="noreferrer" className="hover:opacity-70" title="Open posting">
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {canManage && (d.status === 'failed') && (
                <button type="button" onClick={() => retry(board)} disabled={busyBoard === board} className="hover:opacity-70 disabled:opacity-40" title="Retry">
                  <RefreshCw className={`w-3 h-3 ${busyBoard === board ? 'animate-spin' : ''}`} />
                </button>
              )}
              {canManage && d.status === 'manual_required' && (
                <button type="button" onClick={() => copyPayload(board)} disabled={busyBoard === board} className="hover:opacity-70 disabled:opacity-40" title="Copy ready-to-post payload">
                  {copied === board ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                </button>
              )}
            </span>
          );
        })}
      </div>
      {boards.map((board) => {
        const d = dist[board];
        if (!d.actionItem && !d.error) return null;
        if (d.status === 'published' || d.status === 'pending') return null;
        return (
          <p key={`${board}-note`} className="text-[11px] text-slate-500">
            <b>{BOARD_LABELS[board] || board}:</b> {d.error || d.actionItem}
          </p>
        );
      })}
      {note && <p className="text-[11px] text-rose-600">{note}</p>}
    </div>
  );
};
