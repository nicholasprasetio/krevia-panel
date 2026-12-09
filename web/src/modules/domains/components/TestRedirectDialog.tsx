import { CheckCircle2, FlaskConical, MinusCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Button, Dialog, FormField, Input } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { base } from '../api';

interface TestResult { matched: boolean; status_code: number | null; location: string | null; redirect_id: number | null }

/** "Test button": which rule would handle this URL? */
export function TestRedirectDialog({ open, onOpenChange, accountId, initialUrl }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: number; initialUrl: string }) {
  const [url, setUrl] = useState(initialUrl);
  useEffect(() => { if (open) setUrl(initialUrl); }, [open, initialUrl]);
  const test = useApiMutation<{ url: string }, TestResult>({ url: `${base(accountId)}/redirects/test`, method: 'POST', errorToast: false });
  const err = test.error as (Error & { fields?: Record<string, string> }) | null;
  const run = () => { if (url.trim()) test.mutate({ url: url.trim() }); };
  const r = test.data;
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) test.reset(); }}
      icon={FlaskConical}
      title={t('Uji pengalihan', 'Test redirects')}
      description={t('Ketik alamat lengkap untuk melihat ke mana pengunjung akan diarahkan. Tidak ada yang diubah.', 'Type a full address to see where visitors would be sent. Nothing is changed.')}
      footer={<Button variant="outline" onClick={() => onOpenChange(false)}>{t('Tutup', 'Close')}</Button>}
    >
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); run(); }}>
        <FormField label={t('Alamat yang diuji', 'Address to test')} error={err?.fields?.url}>
          <div className="flex gap-2">
            <Input mono autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://domainanda.id/promo" autoCapitalize="off" spellCheck={false} />
            <Button type="submit" loading={test.isPending} className="shrink-0">{t('Uji', 'Test')}</Button>
          </div>
        </FormField>
        {err && !err.fields?.url && <Alert tone="danger">{err.message}</Alert>}
        {r && (r.matched ? (
          <Alert tone="success" icon={CheckCircle2} title={t(`Dialihkan dengan kode ${r.status_code}`, `Redirected with code ${r.status_code}`)}>
            <span className="break-all font-mono text-xs">{r.location}</span>
          </Alert>
        ) : (
          <Alert tone="neutral" icon={MinusCircle} title={t('Tidak ada aturan yang cocok', 'No rule matches')}>
            {t('Alamat ini dibuka seperti biasa, tanpa pengalihan.', 'This address opens normally, without a redirect.')}
          </Alert>
        ))}
      </form>
    </Dialog>
  );
}
