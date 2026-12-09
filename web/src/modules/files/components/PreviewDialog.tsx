import { Download } from 'lucide-react';
import { Button, Dialog } from '@/components/ui';
import { formatBytes } from '@/lib/format';
import { t } from '@/lib/i18n';
import { downloadUrl, isPreviewable, type Entry } from '../api';

/** Inline preview for images, video, audio and PDF (served with a sandboxed CSP by the API). */
export function PreviewDialog({
  open, onOpenChange, accountId, entry,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  accountId: number;
  entry: Entry | null;
}) {
  const kind = entry ? isPreviewable(entry) : null;
  const src = entry ? downloadUrl(accountId, entry.path, true) : '';
  return (
    <Dialog
      open={open && !!entry}
      onOpenChange={onOpenChange}
      size="xl"
      title={<span className="font-mono text-sm sm:text-base">{entry?.name}</span>}
      description={entry ? `${formatBytes(entry.size)}${entry.mime ? ` · ${entry.mime}` : ''}` : undefined}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t('Tutup', 'Close')}</Button>
          {entry && <Button icon={Download} href={downloadUrl(accountId, entry.path)}>{t('Unduh', 'Download')}</Button>}
        </>
      }
    >
      <div className="flex min-h-40 items-center justify-center overflow-hidden rounded-lg bg-surface-2">
        {kind === 'image' && <img src={src} alt={entry?.name} className="max-h-[65vh] max-w-full object-contain" />}
        {kind === 'video' && <video src={src} controls className="max-h-[65vh] w-full" />}
        {kind === 'audio' && <audio src={src} controls className="my-10 w-full max-w-md" />}
        {kind === 'pdf' && <iframe src={src} title={entry?.name} className="h-[65vh] w-full border-0" sandbox="" />}
      </div>
    </Dialog>
  );
}
