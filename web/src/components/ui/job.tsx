import { CircleCheck, CircleX, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { t, tm, type Text } from '@/lib/i18n';
import { useJob, type Job } from '@/lib/query';
import { Button } from './button';
import { Progress } from './display';
import { CodeBlock } from './layout';
import { Dialog } from './overlay';

export interface JobProgressDialogProps {
  /** Job id from a 202 `{ job: { id } }` response. The dialog is open while this is set. */
  jobId: number | string | null | undefined;
  /** Called when the user closes the dialog (set your jobId state back to null here). */
  onClose: () => void;
  title: Text;
  description?: Text;
  /** Shown in the dialog AND as a success toast when the job finishes (the toast survives when onDone unmounts the dialog). */
  successMessage?: Text;
  onDone?: (job: Job) => void;
  onFailed?: (job: Job) => void;
}

/**
 * Live progress of a background job (polls /api/jobs/:id every second).
 *   const [jobId, setJobId] = useState<number | null>(null);
 *   const res = await install.mutateAsync(v); setJobId(res.job.id);
 *   <JobProgressDialog jobId={jobId} onClose={() => setJobId(null)} title={t('Memasang WordPress', 'Installing WordPress')} />
 */
export function JobProgressDialog({ jobId, onClose, title, description, successMessage, onDone, onFailed }: JobProgressDialogProps) {
  const { data: job, error } = useJob(jobId);
  const [showLog, setShowLog] = useState(false);
  const fired = useRef<string | number | null>(null);
  const status = job?.status;
  const finished = status === 'done' || status === 'failed' || status === 'cancelled';

  useEffect(() => {
    if (!job || !finished || fired.current === job.id) return;
    fired.current = job.id;
    if (status === 'done') {
      // toast first: pages often close or unmount the dialog in onDone, and the user still needs the feedback
      if (successMessage) toast.success(tm(successMessage));
      onDone?.(job);
    } else onFailed?.(job);
  }, [job, finished, status, onDone, onFailed, successMessage]);

  useEffect(() => setShowLog(false), [jobId]);

  const icon =
    status === 'done' ? (
      <CircleCheck className="size-5 text-success" />
    ) : status === 'failed' || error ? (
      <CircleX className="size-5 text-danger" />
    ) : (
      <LoaderCircle className="size-5 animate-spin text-primary" />
    );

  return (
    <Dialog
      open={!!jobId}
      onOpenChange={(o) => !o && onClose()}
      title={title}
      description={description}
      dismissable={finished || !!error}
      footer={
        <>
          {job?.log ? (
            <Button variant="ghost" onClick={() => setShowLog((v) => !v)} className="mr-auto">
              {showLog ? t('Sembunyikan log', 'Hide log') : t('Lihat log', 'Show log')}
            </Button>
          ) : null}
          <Button variant={finished ? 'primary' : 'outline'} onClick={onClose}>
            {finished || error ? t('Tutup', 'Close') : t('Jalankan di latar belakang', 'Run in background')}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4" aria-live="polite">
        <div className="flex items-start gap-3">
          <span className="mt-0.5">{icon}</span>
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-fg">
              {status === 'done'
                ? tm(successMessage ?? { id: 'Selesai!', en: 'Done!' })
                : status === 'failed'
                  ? t('Proses gagal', 'The task failed')
                  : status === 'queued'
                    ? t('Menunggu giliran…', 'Waiting in queue…')
                    : error
                      ? t('Status tidak dapat dimuat', 'Could not load the status')
                      : t('Sedang diproses…', 'Working on it…')}
            </div>
            <div className="mt-0.5 text-sm text-fg-muted">{status === 'failed' ? job?.error || job?.message : error ? error.message : job?.message || t('Anda boleh menutup jendela ini; proses tetap berjalan.', 'You can close this window; the task keeps running.')}</div>
          </div>
          <span className="text-sm font-semibold tabular-nums text-fg-muted">{Math.round(job?.progress ?? 0)}%</span>
        </div>
        <Progress value={job?.progress ?? 0} indeterminate={!job || status === 'queued'} tone={status === 'failed' ? 'danger' : status === 'done' ? 'success' : 'primary'} size="sm" />
        {showLog && job?.log && <CodeBlock code={job.log} title={{ id: 'Log proses', en: 'Task log' }} maxHeight="16rem" />}
      </div>
    </Dialog>
  );
}
