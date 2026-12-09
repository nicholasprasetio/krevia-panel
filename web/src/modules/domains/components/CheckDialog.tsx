import { ShieldCheck } from 'lucide-react';
import { useEffect } from 'react';
import { Button, Dialog } from '@/components/ui';
import { api } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { base, type Domain, type Probe } from '../api';
import { CheckResult } from './CheckResult';

/** Runs the "served" check for a domain as soon as it opens. */
export function CheckDialog({ domain, accountId, onClose }: { domain: Domain | null; accountId: number; onClose: () => void }) {
  const check = useApiMutation<void, Probe>({ fn: () => api<Probe>(`${base(accountId)}/domains/${domain!.id}/check`, { method: 'POST', body: {} }) });
  const { mutate, reset } = check;
  useEffect(() => {
    if (domain) mutate();
    else reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [domain?.id]);
  return (
    <Dialog
      open={!!domain}
      onOpenChange={(v) => !v && onClose()}
      icon={ShieldCheck}
      size="lg"
      title={t(`Cek ${domain?.name ?? ''}`, `Check ${domain?.name ?? ''}`)}
      description={t('Memeriksa DNS, HTTP dan HTTPS domain ini.', 'Checks the DNS, HTTP and HTTPS of this domain.')}
      footer={<Button variant="outline" onClick={onClose}>{t('Tutup', 'Close')}</Button>}
    >
      {check.isPending && !check.data ? (
        <p className="text-sm text-fg-muted">{t('Memeriksa…', 'Checking…')}</p>
      ) : (
        <CheckResult probe={check.data} checking={check.isPending} onRecheck={() => mutate()} />
      )}
    </Dialog>
  );
}
