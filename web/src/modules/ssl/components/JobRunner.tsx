import { CheckCircle2, CircleAlert, MinusCircle } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Dialog, JobProgressDialog } from '@/components/ui';
import { Button } from '@/components/ui';
import { t, useLocale, type Text } from '@/lib/i18n';
import { invalidate, useApiMutation, type Job } from '@/lib/query';
import { summaryText, type AutoSslRunResult } from '../api';

/**
 * Starts a background SSL job (202 { job }), shows progress and, for AutoSSL runs,
 * a per-domain result list afterwards.
 */
export function useSslJob<TVars = any>({ url, body, title, successMessage, refresh }: { url: string | ((v: TVars) => string); body?: (v: TVars) => unknown; title: Text; successMessage?: Text; refresh: string[] }) {
  const [jobId, setJobId] = useState<number | null>(null);
  const [result, setResult] = useState<AutoSslRunResult | null>(null);
  const locale = useLocale();
  const start = useApiMutation<TVars, { job: { id: number }; already_running?: boolean }>({
    url,
    body,
    invalidate: refresh,
    onSuccess: (res) => {
      if (res.already_running) toast.info(t('AutoSSL sedang berjalan, menampilkan prosesnya.', 'AutoSSL is already running, showing its progress.'));
      setJobId(res.job.id);
    },
  });
  const rows = result?.results ?? [];
  const node: ReactNode = (
    <>
      <JobProgressDialog
        jobId={jobId}
        onClose={() => { setJobId(null); invalidate(...refresh); }}
        title={title}
        successMessage={successMessage}
        onDone={(job: Job) => {
          invalidate(...refresh);
          if (job.result && (job.result.summary || job.result.results || job.result.issued !== undefined)) {
            setResult(job.result);
            if (job.result.results?.length) { setJobId(null); }
          }
        }}
      />
      <Dialog
        open={result !== null && jobId === null && rows.length > 0}
        onOpenChange={(o) => !o && setResult(null)}
        title={t('Hasil AutoSSL', 'AutoSSL results')}
        description={summaryText(result)}
        size="lg"
        footer={<Button onClick={() => setResult(null)}>{t('Tutup', 'Close')}</Button>}
      >
        <ul className="grid gap-2">
          {rows.map((r) => {
            const ok = r.status === 'success' || r.status === 'issued' || r.status === 'renewed';
            const skipped = r.status === 'skipped';
            const Icon = ok ? CheckCircle2 : skipped ? MinusCircle : CircleAlert;
            return (
              <li key={`${r.domain_id}-${r.domain}`} className="flex gap-3 rounded-lg border border-line p-3">
                <Icon className={ok ? 'mt-0.5 size-4 shrink-0 text-success' : skipped ? 'mt-0.5 size-4 shrink-0 text-fg-subtle' : 'mt-0.5 size-4 shrink-0 text-danger'} aria-hidden />
                <div className="min-w-0">
                  <div className="font-mono text-sm font-medium">{r.domain}</div>
                  <div className="text-sm text-fg-muted">{locale === 'en' && r.message_en ? r.message_en : r.message}</div>
                </div>
              </li>
            );
          })}
        </ul>
      </Dialog>
    </>
  );
  return { start, node, attach: setJobId, running: start.isPending || jobId !== null };
}
