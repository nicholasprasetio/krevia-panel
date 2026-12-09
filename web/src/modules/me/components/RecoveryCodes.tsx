import { Download } from 'lucide-react';
import { Button, CopyButton } from '@/components/ui';
import { t } from '@/lib/i18n';

/** The 10 one-time recovery codes: copy / download. They are shown only once. */
export function RecoveryCodes({ codes }: { codes: string[] }) {
  const text = codes.join('\n');
  const download = () => {
    const blob = new Blob([`Krevia Panel - ${t('kode pemulihan', 'recovery codes')}\n\n${text}\n`], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'krevia-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="grid gap-3">
      <ul className="grid grid-cols-2 gap-2 rounded-lg border border-line bg-surface-2 p-3 font-mono text-sm" aria-label={t('Kode pemulihan', 'Recovery codes')}>
        {codes.map((c) => (
          <li key={c} className="select-all rounded px-2 py-1 text-center tracking-wide">{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <CopyButton value={text} label={t('Salin semua', 'Copy all')} />
        <Button variant="outline" size="sm" icon={Download} onClick={download}>{t('Unduh .txt', 'Download .txt')}</Button>
      </div>
    </div>
  );
}
