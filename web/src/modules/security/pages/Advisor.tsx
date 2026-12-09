import { CheckCircle2, RefreshCw, ShieldAlert, ShieldCheck, TriangleAlert, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Button, Card, CardContent, CardHeader, ErrorState, PageHeader, Skeleton, StatCard, Tabs, TabsContent, TabsList, TabsTrigger, confirm } from '@/components/ui';
import { api } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { apiKey, invalidate, queryClient, useApi } from '@/lib/query';
import { safe, type Check } from '../api';
import { CheckList, ScoreRing } from '../components/Checks';

interface Advisor { score: number; grade: string; counts: { fail: number; warn: number; ok: number; info: number }; checks: Check[]; generated_at?: string }

const URL = '/api/admin/security/advisor';
const ORDER: Record<string, number> = { fail: 0, warn: 1, info: 2, ok: 3 };
const SEV: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

export default function Advisor() {
  const q = useApi<Advisor>(URL);
  const [busy, setBusy] = useState(false);
  const [fixing, setFixing] = useState<string | null>(null);

  const refresh = async () => {
    setBusy(true);
    const r = await safe(() => api<Advisor>(URL, { query: { refresh: 1 } }));
    setBusy(false);
    if (r) queryClient.setQueryData(apiKey(URL), r);
  };
  const fix = async (c: Check) => {
    if (!c.fix) return;
    const ok = await confirm({
      title: tm(c.fix.label) + '?',
      description: t('Panel akan mengubah konfigurasi server sekarang. Pengaturan ini bisa dikembalikan dari halaman terkait.', 'The panel will change the server configuration now. You can revert it from the related page.'),
      confirmLabel: t('Perbaiki sekarang', 'Fix now'),
    });
    if (!ok) return;
    setFixing(c.fix.key);
    const r = await safe(() => api<{ ok: boolean; score: number; grade: string; checks: Check[] }>(`${URL}/fix`, { method: 'POST', body: { fix: c.fix!.key } }));
    setFixing(null);
    if (r) {
      const counts = { fail: 0, warn: 0, ok: 0, info: 0 };
      r.checks.forEach((x) => { counts[x.status] += 1; });
      queryClient.setQueryData<Advisor>(apiKey(URL), (old) => ({ ...(old as Advisor), score: r.score, grade: r.grade, checks: r.checks, counts }));
      void invalidate('/api/admin/security/firewall', '/api/admin/security/fail2ban', '/api/admin/security/ssh-server', '/api/admin/security/panel', '/api/admin/security/malware');
      const { toast } = await import('sonner');
      toast.success(t('Berhasil menerapkan perbaikan', 'Fix applied successfully'));
    }
  };

  const sorted = [...(q.data?.checks ?? [])].sort((a, b) => ORDER[a.status] - ORDER[b.status] || (SEV[a.severity ?? 'info'] - SEV[b.severity ?? 'info']));
  const todo = sorted.filter((c) => c.status === 'fail' || c.status === 'warn');
  const d = q.data;

  return (
    <div className="grid gap-6">
      <PageHeader icon={ShieldCheck} title={t('Penasihat keamanan', 'Security advisor')}
        description={t('Daftar periksa keamanan server dengan tingkat risiko dan perbaikan satu klik.', 'A server security checklist with risk levels and one-click fixes.')}
        actions={<Button variant="outline" icon={RefreshCw} loading={busy} onClick={() => void refresh()}>{t('Periksa ulang', 'Re-check')}</Button>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <>
          <Card>
            <CardContent className="flex flex-wrap items-center gap-6">
              {d ? <ScoreRing score={d.score} grade={d.grade} /> : <Skeleton className="h-28 w-28 rounded-full" />}
              <div className="min-w-0 flex-1 basis-60">
                <h2 className="text-lg font-semibold text-fg">{!d ? <Skeleton className="h-6 w-60" /> : todo.length === 0 ? t('Server Anda dalam kondisi baik', 'Your server looks healthy') : t(`${todo.length} masalah perlu ditangani`, `${todo.length} issue${todo.length === 1 ? '' : 's'} need attention`)}</h2>
                <p className="mt-1 text-sm text-fg-muted">
                  {t('Tangani butir berisiko tinggi lebih dulu. ', 'Handle high-risk items first. ')}
                  {d?.generated_at && t(`Diperiksa ${formatRelative(d.generated_at)}.`, `Checked ${formatRelative(d.generated_at)}.`)}
                </p>
              </div>
            </CardContent>
          </Card>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard loading={!d} label={t('Gagal', 'Failing')} value={d?.counts.fail ?? 0} icon={XCircle} tone="danger" />
            <StatCard loading={!d} label={t('Peringatan', 'Warnings')} value={d?.counts.warn ?? 0} icon={TriangleAlert} tone="warning" />
            <StatCard loading={!d} label={t('Aman', 'Passing')} value={d?.counts.ok ?? 0} icon={CheckCircle2} tone="success" />
            <StatCard loading={!d} label={t('Informasi', 'Info')} value={d?.counts.info ?? 0} icon={ShieldAlert} tone="info" />
          </div>
          <Card>
            <CardHeader title={t('Pemeriksaan', 'Checks')} icon={ShieldCheck} />
            {!d ? <CardContent className="grid gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</CardContent> : (
              <Tabs className="min-w-0" defaultValue={todo.length ? 'todo' : 'all'}>
                <div className="px-4"><TabsList><TabsTrigger value="todo" count={todo.length}>{t('Perlu tindakan', 'Needs action')}</TabsTrigger><TabsTrigger value="all" count={sorted.length}>{t('Semua', 'All')}</TabsTrigger></TabsList></div>
                <TabsContent value="todo">{todo.length ? <CheckList checks={todo} onFix={(c) => void fix(c)} fixing={fixing} /> : <p className="px-4 py-8 text-center text-sm text-fg-muted">{t('Tidak ada yang perlu ditangani. Bagus!', 'Nothing needs action. Nice!')}</p>}</TabsContent>
                <TabsContent value="all"><CheckList checks={sorted} onFix={(c) => void fix(c)} fixing={fixing} /></TabsContent>
              </Tabs>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
