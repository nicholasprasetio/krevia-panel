import { CheckCircle2, XCircle } from 'lucide-react';
import { Button, Dialog } from '@/components/ui';
import { t } from '@/lib/i18n';
import type { BulkResult } from '../api';

const ACTION: Record<string, { id: string; en: string }> = {
  suspend: { id: 'Penangguhan', en: 'Suspension' },
  unsuspend: { id: 'Pengaktifan kembali', en: 'Unsuspension' },
  change_package: { id: 'Ganti paket', en: 'Package change' },
};

/** Per-account outcome of a bulk action (the API always answers 200 with per-item results). */
export function BulkResultDialog({ result, onClose }: { result: BulkResult | null; onClose: () => void }) {
  if (!result) return null;
  const a = ACTION[result.action] ?? { id: result.action, en: result.action };
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={t(`${a.id}: ${result.succeeded} berhasil, ${result.failed} gagal`, `${a.en}: ${result.succeeded} succeeded, ${result.failed} failed`)}
      tone={result.failed ? 'warning' : 'default'}
      footer={<Button onClick={onClose}>{t('Tutup', 'Close')}</Button>}
    >
      <ul className="grid max-h-80 gap-1 overflow-auto text-sm">
        {result.results.map((r) => (
          <li key={r.id} className="flex items-start gap-2 rounded-md px-2 py-1.5 odd:bg-surface-2">
            {r.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />}
            <span className="font-mono">{r.username}</span>
            {!r.ok && r.error && <span className="text-fg-muted">{r.error}</span>}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
