import { Bell, Send, Undo2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge, Button, Card, CardContent, CardHeader, Checkbox, ErrorState, PageHeader, PageLoader, SaveBar, Switch } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { API, type NotificationItem, type Rule } from '../api';

const URL_ = `${API}/settings/notifications`;
const GROUPS: { key: NotificationItem['group']; id: string; en: string }[] = [
  { key: 'account', id: 'Akun hosting', en: 'Hosting accounts' },
  { key: 'domain', id: 'Domain', en: 'Domains' },
  { key: 'user', id: 'Pengguna', en: 'Users' },
  { key: 'system', id: 'Sistem', en: 'System' },
];
const RECIPIENT_LABEL: Record<string, [string, string]> = { super_admin: ['Super admin', 'Super admin'], reseller: ['Reseller', 'Reseller'], owner: ['Pemilik akun', 'Account owner'] };
const same = (a: Rule, b: Rule) => (Object.keys(a) as (keyof Rule)[]).every((k) => a[k] === b[k]);

export default function Notifications() {
  const q = useApi<{ items: NotificationItem[] }>(URL_);
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return q.data ? <Editor items={q.data.items} /> : <PageLoader />;
}

function Editor({ items }: { items: NotificationItem[] }) {
  const [draft, setDraft] = useState<Record<string, Rule>>(() => Object.fromEntries(items.map((i) => [i.key, i.rule])));
  const changed = useMemo(() => items.filter((i) => !same(draft[i.key]!, i.rule)), [items, draft]);
  const save = useApiMutation<{ rules: Record<string, Partial<Rule>> }>({ method: 'PUT', url: URL_, invalidate: [URL_], success: { id: 'Berhasil menyimpan aturan notifikasi', en: 'Notification rules saved' } });
  const test = useApiMutation<string, { ok: boolean; sent: { panel: boolean; email: boolean } }>({
    url: `${URL_}/test`, body: (event) => ({ event }),
    success: (r) => ({ id: `Berhasil mengirim contoh notifikasi${r.sent.panel ? ' ke bel panel' : ''}${r.sent.email ? ' dan email Anda' : ''}`, en: `Sample notice sent${r.sent.panel ? ' to your panel bell' : ''}${r.sent.email ? ' and your email' : ''}` }),
  });
  const set = (key: string, patch: Partial<Rule>) => setDraft((d) => ({ ...d, [key]: { ...d[key]!, ...patch } }));
  const onSave = async () => {
    const rules = Object.fromEntries(changed.map((i) => [i.key, draft[i.key]!]));
    await save.mutateAsync({ rules });
  };
  return (
    <div className="grid gap-6 pb-24">
      <PageHeader icon={Bell} title={t('Notifikasi', 'Notifications')} description={t('Tentukan kejadian apa yang memberi tahu siapa, lewat bel di panel atau email.', 'Choose which events notify whom, through the panel bell or email.')} />
      {GROUPS.map((g) => {
        const rows = items.filter((i) => i.group === g.key);
        if (!rows.length) return null;
        return (
          <Card key={g.key}>
            <CardHeader title={t(g.id, g.en)} />
            <CardContent className="p-0">
              <ul className="divide-y divide-line">
                {rows.map((i) => {
                  const r = draft[i.key]!;
                  const isDefault = same(r, i.default);
                  return (
                    <li key={i.key} className="grid gap-3 px-4 py-4 sm:px-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{i.label}</span>
                          {!isDefault && <Badge tone="primary" size="sm">{t('Diubah', 'Changed')}</Badge>}
                        </div>
                        <p className="mt-0.5 text-sm text-fg-muted">{i.description}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                        <Switch checked={r.enabled} onCheckedChange={(v) => set(i.key, { enabled: v })} label={r.enabled ? t('Aktif', 'On') : t('Mati', 'Off')} aria-label={`${i.label}: ${t('aktif', 'enabled')}`} />
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2" role="group" aria-label={t('Saluran', 'Channels')}>
                          <Checkbox disabled={!r.enabled} checked={r.panel} onCheckedChange={(v) => set(i.key, { panel: v === true })} label={t('Bel panel', 'Panel bell')} />
                          <Checkbox disabled={!r.enabled} checked={r.email} onCheckedChange={(v) => set(i.key, { email: v === true })} label="Email" />
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2" role="group" aria-label={t('Penerima', 'Recipients')}>
                          {i.recipients.map((rc) => (
                            <Checkbox key={rc} disabled={!r.enabled} checked={r[rc as keyof Rule] as boolean} onCheckedChange={(v) => set(i.key, { [rc]: v === true } as Partial<Rule>)}
                              label={t(RECIPIENT_LABEL[rc]?.[0] ?? rc, RECIPIENT_LABEL[rc]?.[1] ?? rc)} />
                          ))}
                        </div>
                        <div className="ml-auto flex gap-1 lg:ml-0">
                          <Button size="xs" variant="ghost" icon={Send} loading={test.isPending && test.variables === i.key} disabled={!same(r, i.rule)} onClick={() => test.mutate(i.key)}>{t('Uji', 'Test')}</Button>
                          {!isDefault && <Button size="xs" variant="ghost" icon={Undo2} onClick={() => set(i.key, i.default)}>{t('Bawaan', 'Default')}</Button>}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
        );
      })}
      <p className="text-xs text-fg-muted">{t('Tombol "Uji" mengirim contoh pemberitahuan hanya ke Anda, sesuai aturan yang sudah disimpan.', 'The "Test" button sends a sample notice to you only, using the saved rule.')}</p>
      <SaveBar dirty={changed.length > 0} saving={save.isPending} message={t(`${changed.length} aturan diubah`, `${changed.length} rules changed`)}
        onReset={() => setDraft(Object.fromEntries(items.map((i) => [i.key, i.rule])))} onSave={() => void onSave()} />
    </div>
  );
}
