import { FileCode2, Network } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Card, CardContent, CardHeader, CodeBlock, ErrorState, FormField, PageHeader, PageLoader, Section, SectionStack, SaveBar, Switch, Textarea } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { isIp } from '../api';

interface Secondary {
  allow_transfer: string[];
  also_notify: string[];
  include_nameserver_ips: boolean;
  effective: { allow_transfer: string[]; also_notify: string[] };
  nameserver_ips: string[];
  server_ip: string;
  zones: number;
}

/** Admin (super admin): secondary DNS (zone transfers + notify) and a ready-made config for the secondary server. */
export default function AdminSecondary() {
  const { data, isLoading, error, refetch } = useApi<Secondary>('/api/admin/dns/secondary');
  if (isLoading) return <PageLoader />;
  if (error || !data) return <ErrorState error={error} onRetry={refetch} />;
  return <Form s={data} />;
}

const toLines = (a: string[]) => a.join('\n');
const fromLines = (s: string) => s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);

function Form({ s }: { s: Secondary }) {
  const [transfer, setTransfer] = useState(toLines(s.allow_transfer));
  const [notify, setNotify] = useState(toLines(s.also_notify));
  const [incl, setIncl] = useState(s.include_nameserver_ips);
  const [errs, setErrs] = useState<{ allow_transfer?: string; also_notify?: string }>({});
  const [warnings, setWarnings] = useState<string[]>([]);
  const dirty = fromLines(transfer).join() !== s.allow_transfer.join() || fromLines(notify).join() !== s.also_notify.join() || incl !== s.include_nameserver_ips;

  const save = useApiMutation<any, Secondary & { warnings?: string[] }>({
    method: 'PUT',
    url: '/api/admin/dns/secondary',
    invalidate: ['/api/admin/dns/secondary'],
    errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan DNS sekunder', en: 'Secondary DNS settings saved' },
  });
  const cfg = useApi<{ zones: number; primary_ip: string; content: string }>('/api/admin/dns/secondary/config', { staleTime: 0 });
  useEffect(() => {
    void cfg.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.allow_transfer.join(), s.also_notify.join(), s.include_nameserver_ips]);

  async function onSave() {
    // Client-side check first so a typo is shown under the right field.
    const badCidr = fromLines(transfer).find((x) => {
      const [ip, bits, extra] = x.split('/');
      if (extra !== undefined || !isIp(ip)) return true;
      if (bits === undefined) return false;
      const max = ip.includes(':') ? 128 : 32;
      return !/^\d{1,3}$/.test(bits) || Number(bits) > max;
    });
    const badNotify = fromLines(notify).find((x) => !isIp(x));
    const next: { allow_transfer?: string; also_notify?: string } = {};
    if (badCidr) next.allow_transfer = t(`“${badCidr}” bukan alamat IP atau CIDR yang valid.`, `“${badCidr}” is not a valid IP address or CIDR.`);
    if (badNotify) next.also_notify = t(`“${badNotify}” bukan alamat IP yang valid.`, `“${badNotify}” is not a valid IP address.`);
    setErrs(next);
    if (badCidr || badNotify) return;
    try {
      const res = await save.mutateAsync({ allow_transfer: fromLines(transfer), also_notify: fromLines(notify), include_nameserver_ips: incl });
      setWarnings(res.warnings ?? []);
    } catch (e: any) {
      const f = e?.fields as Record<string, string> | undefined;
      // ApiError.fields is {} when the server sent no field map: route the message by its prefix.
      if (f && Object.keys(f).length) setErrs(f);
      else setErrs(/notify/i.test(String(e?.message)) ? { also_notify: e?.message } : { allow_transfer: e?.message });
    }
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6 pb-24">
      <PageHeader
        icon={Network}
        title={t('DNS Sekunder', 'Secondary DNS')}
        description={t('Salin semua zona ke server nameserver kedua agar DNS tetap hidup jika server utama mati.', 'Copy every zone to a second nameserver so DNS stays up when the main server goes down.')}
      />
      {warnings.length > 0 && (
        <Alert tone="warning" onDismiss={() => setWarnings([])}>
          <ul className="list-disc pl-5">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </Alert>
      )}
      <SectionStack>
        <Section title={t('Izinkan transfer zona', 'Allow zone transfers')} description={t('Alamat IP (atau CIDR) server sekunder yang boleh menyalin zona dari sini. Satu per baris.', 'IP addresses (or CIDRs) of secondary servers allowed to copy zones from here. One per line.')}>
          <FormField label="allow-transfer" error={errs.allow_transfer} hint={t('Contoh: 203.0.113.10 atau 203.0.113.0/24. Maksimum 30.', 'Example: 203.0.113.10 or 203.0.113.0/24. Max 30.')}>
            <Textarea mono rows={4} value={transfer} onChange={(e) => { setTransfer(e.target.value); setErrs((x) => ({ ...x, allow_transfer: undefined })); }} placeholder="203.0.113.10" />
          </FormField>
          <Switch
            checked={incl}
            onCheckedChange={setIncl}
            label={t('Otomatis sertakan IP nameserver', 'Automatically include nameserver IPs')}
            description={t('IP ns1/ns2 ditambahkan jika berbeda dengan server ini.', 'ns1/ns2 IPs are added when they differ from this server.')}
          />
          <p className="text-xs text-fg-subtle">
            {t('Berlaku sekarang:', 'In effect now:')} <span className="font-mono">{s.effective.allow_transfer.join(', ') || t('tidak ada (transfer ditutup)', 'none (transfers closed)')}</span>
          </p>
        </Section>
        <Section title={t('Beri tahu server sekunder', 'Notify secondary servers')} description={t('Server ini mengabari alamat berikut saat zona berubah, supaya salinan segera diperbarui.', 'This server pings these addresses whenever a zone changes so copies refresh right away.')}>
          <FormField label="also-notify" error={errs.also_notify} hint={t('Hanya alamat IP, satu per baris. Maksimum 30.', 'IP addresses only, one per line. Max 30.')}>
            <Textarea mono rows={3} value={notify} onChange={(e) => { setNotify(e.target.value); setErrs((x) => ({ ...x, also_notify: undefined })); }} placeholder="203.0.113.10" />
          </FormField>
          <p className="text-xs text-fg-subtle">
            {t('Berlaku sekarang:', 'In effect now:')} <span className="font-mono">{s.effective.also_notify.join(', ') || t('tidak ada', 'none')}</span>
          </p>
        </Section>
      </SectionStack>

      <Card>
        <CardHeader icon={FileCode2} title={t('Konfigurasi untuk server sekunder', 'Config for the secondary server')} description={t(`Tempel ke named.conf di server sekunder. Mencakup ${cfg.data?.zones ?? s.zones} zona dengan primary ${cfg.data?.primary_ip ?? s.server_ip}.`, `Paste into named.conf on the secondary server. Covers ${cfg.data?.zones ?? s.zones} zones with primary ${cfg.data?.primary_ip ?? s.server_ip}.`)} />
        <CardContent>{cfg.isLoading ? <PageLoader /> : cfg.data ? <CodeBlock code={cfg.data.content} maxHeight="20rem" /> : <ErrorState error={cfg.error} onRetry={cfg.refetch} />}</CardContent>
      </Card>

      <SaveBar
        dirty={dirty}
        saving={save.isPending}
        onSave={onSave}
        onReset={() => {
          setTransfer(toLines(s.allow_transfer));
          setNotify(toLines(s.also_notify));
          setIncl(s.include_nameserver_ips);
          setErrs({});
        }}
      />
    </div>
  );
}
