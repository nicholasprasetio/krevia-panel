import { Pencil, ShieldHalf } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, DataTable, FormDialog, FormField, PageHeader, StatusBadge, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { domainType, safe } from '../api';
import { ModsecEvents, type ModsecEvent } from '../components/Events';

interface Dom { id: number; name: string; type: string; enabled: boolean; disabled_rules: number[] }
interface Res { available: boolean; mode: string; crs: boolean; domains: Dom[] }

export default function ModSecurityHosting() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/security/modsecurity`;
  const q = useApi<Res>(base);
  const events = useApi<{ items: ModsecEvent[] }>(`${base}/events`);
  const [edit, setEdit] = useState<Dom | null>(null);
  const save = useApiMutation<{ d: Dom; enabled: boolean; rules: number[] }>({
    method: 'PUT', url: (v) => `${base}/${v.d.id}`, body: (v) => ({ enabled: v.enabled, disabled_rules: v.rules }),
    invalidate: [base, `/api/accounts/${accountId}/security/overview`],
    success: (_r, v) => (v.enabled ? { id: 'Berhasil menyimpan pengaturan ModSecurity', en: 'ModSecurity settings saved successfully' } : { id: 'Berhasil mematikan ModSecurity', en: 'ModSecurity turned off successfully' }),
  });
  const av = q.data?.available;

  const columns: Column<Dom>[] = [
    { key: 'name', header: t('Situs', 'Site'), primary: true, render: (d) => <span className="font-medium">{d.name}</span> },
    { key: 'type', header: t('Jenis', 'Type'), hideBelowLg: true, render: (d) => <Badge tone="neutral">{domainType(d.type)}</Badge> },
    { key: 'enabled', header: t('Perlindungan', 'Protection'), render: (d) => (
      <Switch size="sm" aria-label={t(`Perlindungan ModSecurity untuk ${d.name}`, `ModSecurity protection for ${d.name}`)} checked={d.enabled} disabled={!av || save.isPending}
        onCheckedChange={(on) => void safe(() => save.mutateAsync({ d, enabled: on, rules: d.disabled_rules }))} label={d.enabled ? t('Aktif', 'On') : t('Mati', 'Off')} />
    ) },
    { key: 'rules', header: t('Aturan dimatikan', 'Disabled rules'), hideBelowLg: true, render: (d) => (d.disabled_rules.length ? <span className="font-mono text-xs">{d.disabled_rules.join(', ')}</span> : <span className="text-fg-subtle">-</span>) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader icon={ShieldHalf} title="ModSecurity" description={t('Firewall aplikasi web (WAF) yang menahan serangan seperti SQL injection dan XSS sebelum sampai ke situs Anda.', 'A web application firewall (WAF) that stops attacks like SQL injection and XSS before they reach your site.')}
        badge={q.data ? <StatusBadge status={av ? 'active' : 'disabled'} label={av ? (q.data.mode === 'DetectionOnly' ? t('Hanya mencatat', 'Detect only') : t('Memblokir', 'Blocking')) : t('Belum tersedia', 'Not available')} /> : undefined} />
      {q.data && !av && <Alert tone="info" title={t('ModSecurity belum diaktifkan penyedia', 'ModSecurity is not enabled by your host')}>{t('Anda belum bisa mengaktifkannya per situs. Hubungi penyedia hosting.', 'You cannot enable it per site yet. Contact your host.')}</Alert>}
      {q.data && av && q.data.mode === 'DetectionOnly' && <Alert tone="info" title={t('Mode pencatatan', 'Detection mode')}>{t('Serangan hanya dicatat, belum diblokir. Penyedia hosting bisa mengubah ke mode memblokir.', 'Attacks are logged but not blocked yet. Your host can switch to blocking mode.')}</Alert>}
      <Tabs className="min-w-0" defaultValue="sites">
        <TabsList>
          <TabsTrigger value="sites">{t('Situs', 'Sites')}</TabsTrigger>
          <TabsTrigger value="events">{t('Peristiwa', 'Events')}</TabsTrigger>
        </TabsList>
        <TabsContent value="sites" className="pt-4">
          <DataTable rows={q.data?.domains ?? []} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} columns={columns} caption={t('Situs dan ModSecurity', 'Sites and ModSecurity')}
            rowActions={(d) => [{ label: t('Atur pengecualian aturan', 'Edit rule exceptions'), icon: Pencil, disabled: !av, onSelect: () => setEdit(d) }]}
            empty={{ icon: ShieldHalf, title: t('Belum ada situs', 'No sites yet'), description: t('Tambahkan domain terlebih dulu untuk mengaktifkan perlindungan.', 'Add a domain first to turn on protection.') }} />
        </TabsContent>
        <TabsContent value="events" className="pt-4">
          <ModsecEvents rows={events.data?.items ?? []} loading={events.isLoading} error={events.error} onRetry={() => void events.refetch()} />
        </TabsContent>
      </Tabs>
      <RulesDialog d={edit} onClose={() => setEdit(null)} onSave={async (d, rules) => { await save.mutateAsync({ d, enabled: d.enabled, rules }); void invalidate(base); }} />
    </div>
  );
}

function RulesDialog({ d, onClose, onSave }: { d: Dom | null; onClose: () => void; onSave: (d: Dom, rules: number[]) => Promise<void> }) {
  const form = useForm({ rules: '' });
  const [last, setLast] = useState<number | null>(null);
  if (d && last !== d.id) { setLast(d.id); form.reset({ rules: d.disabled_rules.join(', ') }); }
  return (
    <FormDialog open={!!d} onOpenChange={(v) => { if (!v) { setLast(null); onClose(); } }} icon={Pencil}
      title={t(`Pengecualian aturan: ${d?.name ?? ''}`, `Rule exceptions: ${d?.name ?? ''}`)}
      description={t('Jika ModSecurity memblokir pengunjung yang sah (false positive), matikan aturan yang bermasalah di sini.', 'If ModSecurity blocks legitimate visitors (a false positive), turn off the offending rule here.')}
      submitLabel={t('Simpan', 'Save')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const parts = v.rules.split(/[\s,;]+/).filter(Boolean);
        const ids = parts.map(Number);
        if (ids.some((n) => !Number.isInteger(n) || n <= 0)) { form.setError('rules', t('Gunakan angka ID aturan, dipisah koma.', 'Use numeric rule IDs separated by commas.')); return; }
        if (d) await onSave(d, ids);
        setLast(null); onClose();
      })}>
      <FormField label={t('ID aturan yang dimatikan', 'Disabled rule IDs')} error={form.errors.rules} hint={t('Pisahkan dengan koma, maksimal 50. Contoh: 942100, 949110. ID ada di tab Peristiwa.', 'Separate with commas, up to 50. Example: 942100, 949110. IDs are in the Events tab.')}>
        <Textarea mono rows={3} {...form.bind('rules')} />
      </FormField>
    </FormDialog>
  );
}
