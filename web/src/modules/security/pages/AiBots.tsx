import { Bot, FileText, Pencil, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Checkbox, CodeBlock, DataTable, Dialog, FormDialog, PageHeader, Skeleton, StatusBadge, Switch, type Column } from '@/components/ui';
import { api } from '@/lib/api';
import { t, tm } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { SEC_PURPOSE, safe } from '../api';

interface Cat { key: string; name: string; vendor: string; purpose: 'training' | 'assistant' | 'search'; robots_only: boolean }
interface Dom { id: number; name: string; type: string; enabled: boolean; bots: string[]; robots_hint: boolean }
interface Res { catalog: Cat[]; presets: { training: string[]; all: string[] }; domains: Dom[] }
interface Target { dom: Dom | null; all: boolean }

export default function AiBots() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/security/ai-bots`;
  const q = useApi<Res>(base);
  const [target, setTarget] = useState<Target | null>(null);
  const [robots, setRobots] = useState<{ domain: string; robots_txt: string; note: string } | null>(null);

  const showRobots = async (d: Dom) => {
    const r = await safe(() => api<{ domain: string; robots_txt: string; note: string }>(`${base}/${d.id}/robots-txt`));
    if (r) setRobots(r);
  };
  const columns: Column<Dom>[] = [
    { key: 'name', header: t('Situs', 'Site'), primary: true, render: (d) => <span className="font-medium">{d.name}</span> },
    { key: 'enabled', header: t('Status', 'Status'), render: (d) => <StatusBadge status={d.enabled ? 'active' : 'disabled'} label={d.enabled ? t('Memblokir', 'Blocking') : t('Mati', 'Off')} /> },
    { key: 'bots', header: t('Bot diblokir', 'Blocked bots'), hideBelowLg: true, render: (d) => (d.enabled ? <Badge tone="primary">{t(`${d.bots.length} bot`, `${d.bots.length} bots`)}</Badge> : <span className="text-fg-subtle">-</span>) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader icon={Bot} title={t('Blokir bot AI', 'AI bot blocking')}
        description={t('Cegah perayap AI seperti GPTBot dan ClaudeBot mengambil konten situs Anda untuk melatih model mereka.', 'Stop AI crawlers like GPTBot and ClaudeBot from taking your content to train their models.')}
        actions={<Button icon={Sparkles} disabled={!q.data?.domains.length} onClick={() => setTarget({ dom: null, all: true })}>{t('Terapkan ke semua situs', 'Apply to all sites')}</Button>} />
      <Alert tone="info" title={t('Cara kerjanya', 'How it works')}>
        {t('Bot yang dipilih menerima 403 Forbidden, dan situs mengirim header "noai". Bot yang hanya membaca robots.txt (Google-Extended, Applebot-Extended) diatur lewat robots.txt yang bisa Anda salin.', 'Selected bots get 403 Forbidden and the site sends a "noai" header. Bots that only read robots.txt (Google-Extended, Applebot-Extended) are handled with a robots.txt you can copy.')}
      </Alert>
      {q.isLoading ? <Skeleton className="h-40 w-full" /> : (
        <DataTable rows={q.data?.domains ?? []} error={q.error} onRetry={() => void q.refetch()} columns={columns} caption={t('Blokir bot AI per situs', 'AI bot blocking per site')}
          onRowClick={(d) => setTarget({ dom: d, all: false })}
          rowActions={(d) => [
            { label: t('Atur bot', 'Choose bots'), icon: Pencil, onSelect: () => setTarget({ dom: d, all: false }) },
            { label: t('Lihat robots.txt', 'View robots.txt'), icon: FileText, disabled: !d.enabled, onSelect: () => void showRobots(d) },
          ]}
          empty={{ icon: Bot, title: t('Belum ada situs', 'No sites yet'), description: t('Tambahkan domain agar bisa mengaktifkan blokir bot AI.', 'Add a domain to enable AI bot blocking.') }} />
      )}
      {q.data && <BotDialog res={q.data} target={target} onClose={() => setTarget(null)} base={base} accountId={accountId} />}
      <Dialog open={!!robots} onOpenChange={(v) => !v && setRobots(null)} icon={FileText} size="lg" title={`robots.txt - ${robots?.domain ?? ''}`} description={robots?.note}>
        <CodeBlock code={robots?.robots_txt ?? ''} maxHeight="320px" />
      </Dialog>
    </div>
  );
}

function BotDialog({ res, target, onClose, base, accountId }: { res: Res; target: Target | null; onClose: () => void; base: string; accountId: number }) {
  const [sel, setSel] = useState<string[]>([]);
  const [hint, setHint] = useState(true);
  const [on, setOn] = useState(true);
  const [key, setKey] = useState<string | null>(null);
  const k = target ? (target.all ? 'all' : String(target.dom?.id)) : null;
  if (k !== key) {
    setKey(k);
    if (target) {
      if (target.all) { setSel(res.presets.training); setHint(true); setOn(true); }
      else { setSel(target.dom!.bots.length ? target.dom!.bots : res.presets.training); setHint(target.dom!.robots_hint); setOn(true); }
    }
  }
  const body = { enabled: on, bots: sel, robots_hint: hint };
  const save = useApiMutation<void>({
    fn: () => api(target?.all ? `${base}/apply-all` : `${base}/${target?.dom?.id}`, { method: target?.all ? 'POST' : 'PUT', body }),
    invalidate: [base, `/api/accounts/${accountId}/security/overview`],
    success: { id: 'Berhasil menyimpan blokir bot AI', en: 'AI bot blocking saved successfully' },
  });
  const toggle = (key: string, v: boolean) => setSel((s) => (v ? [...new Set([...s, key])] : s.filter((x) => x !== key)));
  const groups = (['training', 'assistant', 'search'] as const).map((p) => ({ p, bots: res.catalog.filter((c) => c.purpose === p) })).filter((g) => g.bots.length);
  return (
    <FormDialog open={!!target} onOpenChange={(v) => !v && onClose()} icon={Bot} size="lg"
      title={target?.all ? t('Terapkan ke semua situs', 'Apply to all sites') : t(`Blokir bot AI: ${target?.dom?.name ?? ''}`, `AI bots: ${target?.dom?.name ?? ''}`)}
      description={target?.all ? t('Pengaturan ini menimpa semua situs di akun Anda sekaligus.', 'These settings replace the ones on every site in your account.') : undefined}
      submitLabel={t('Simpan', 'Save')} submitting={save.isPending} submitDisabled={on && sel.length === 0}
      onSubmit={async (e) => { e.preventDefault(); try { await save.mutateAsync(); onClose(); } catch { /* toasted */ } }}
    >
      <div className="grid gap-4">
        <Switch checked={on} onCheckedChange={setOn} label={t('Blokir bot AI', 'Block AI bots')} description={t('Matikan untuk mengizinkan semua bot kembali.', 'Turn off to allow all bots again.')} />
        {on && (
          <>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setSel(res.presets.training)}>{t('Hanya pelatihan AI', 'AI training only')}</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setSel(res.presets.all)}>{t('Semua bot AI', 'All AI bots')}</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setSel([])}>{t('Kosongkan', 'Clear')}</Button>
            </div>
            {groups.map((g) => (
              <fieldset key={g.p} className="grid gap-2">
                <legend className="mb-1 text-sm font-semibold text-fg">{tm(SEC_PURPOSE[g.p])}</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {g.bots.map((b) => (
                    <Checkbox key={b.key} checked={sel.includes(b.key)} onCheckedChange={(v) => toggle(b.key, v === true)} label={b.name}
                      description={`${b.vendor}${b.robots_only ? ' - robots.txt' : ''}`} />
                  ))}
                </div>
              </fieldset>
            ))}
            <Switch checked={hint} onCheckedChange={setHint} label={t('Kirim petunjuk robots.txt', 'Send robots.txt hints')} description={t('Menambahkan header X-Robots-Tag "noai, noimageai".', 'Adds the X-Robots-Tag "noai, noimageai" header.')} />
          </>
        )}
      </div>
    </FormDialog>
  );
}
