import { ArrowRightLeft, CheckCircle2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, Dialog, FormDialog, FormField, Input, Select, Switch } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation, useDebouncedValue } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { base, showWarnings, type AdminDomain, type Domain, type DomainListResponse } from '../api';

interface AccountRow { id: number; username: string; primary_domain: string; status: string }
interface MoveResult { ok: boolean; domain: { id: number; name: string; account_id: number; document_root: string }; moved_with: string[]; notes: string[]; warnings: string[] }

export function MoveDomainDialog({ domain, onClose }: { domain: AdminDomain | null; onClose: () => void }) {
  if (!domain) return null;
  return <MoveForm key={domain.id} domain={domain} onClose={onClose} />;
}

function MoveForm({ domain, onClose }: { domain: AdminDomain; onClose: () => void }) {
  const needsParent = domain.type === 'subdomain' || domain.type === 'alias';
  const form = useForm({ account_id: '', parent_id: '', document_root: '', move_files: false });
  const [search, setSearch] = useState('');
  const dSearch = useDebouncedValue(search, 250);
  const [result, setResult] = useState<MoveResult | null>(null);
  const accounts = useApi<{ items: AccountRow[] }>('/api/admin/accounts', { params: { perPage: 50, search: dSearch, status: 'active' }, keepPrevious: true });
  const targetId = form.values.account_id;
  const sites = useApi<DomainListResponse>(needsParent && targetId ? `${base(targetId)}/domains` : null, { params: { perPage: 200 } });
  const parents: Domain[] = (sites.data?.items ?? []).filter((d) => (domain.type === 'subdomain' ? d.type === 'primary' || d.type === 'addon' : d.type !== 'alias'));
  const options = (accounts.data?.items ?? []).filter((a) => a.id !== domain.account_id);

  const move = useApiMutation<Record<string, unknown>, MoveResult>({
    url: `/api/admin/domains/${domain.id}/move`,
    invalidate: ['/api/admin/domains'],
    errorToast: false,
    success: { id: 'Berhasil memindahkan domain', en: 'Domain moved successfully' },
  });

  if (result) {
    return (
      <Dialog open onOpenChange={(v) => !v && onClose()} icon={CheckCircle2} title={t(`${result.domain.name} dipindahkan`, `${result.domain.name} moved`)} footer={<Button onClick={onClose}>{t('Selesai', 'Done')}</Button>}>
        <div className="grid gap-3">
          {result.moved_with.length > 0 && <Alert tone="info" title={t('Ikut dipindahkan', 'Moved along')}><span className="font-mono text-xs">{result.moved_with.join(', ')}</span></Alert>}
          {result.notes.map((n, i) => <Alert key={i} tone="neutral">{n}</Alert>)}
          {result.warnings.map((n, i) => <Alert key={`w${i}`} tone="warning">{n}</Alert>)}
          <p className="text-sm text-fg-muted">{t('Folder baru:', 'New folder:')} <span className="font-mono">~/{result.domain.document_root}</span></p>
        </div>
      </Dialog>
    );
  }

  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={ArrowRightLeft}
      size="lg"
      title={t(`Pindahkan ${domain.name}`, `Move ${domain.name}`)}
      description={t(`Dari akun ${domain.account.username} ke akun hosting lain.`, `From account ${domain.account.username} to another hosting account.`)}
      submitLabel={t('Pindahkan domain', 'Move domain')}
      submitDisabled={!targetId || (needsParent && !form.values.parent_id)}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = { account_id: Number(v.account_id), move_files: v.move_files };
        if (needsParent) body.parent_id = Number(v.parent_id);
        if (v.document_root.trim()) body.document_root = v.document_root.trim();
        const res = await move.mutateAsync(body);
        showWarnings(res);
        setResult(res);
      })}
    >
      <div className="grid gap-4">
        <Alert tone="warning" title={t('Yang berubah saat dipindahkan', 'What changes when moving')}>
          {t('Zona DNS dibuat ulang dengan isi bawaan, sedangkan SSL dan email domain ini dibersihkan. Pengaturan PHP, HTTPS, mode perawatan dan pengalihan ikut dibawa.', 'The DNS zone is recreated with defaults, and the SSL and email of this domain are cleaned up. PHP, HTTPS, maintenance mode and redirects are carried over.')}
          {(domain.type === 'addon' || domain.type === 'subdomain') && t(' Subdomain dan alias yang menempel ikut pindah.', ' Attached subdomains and aliases move along.')}
        </Alert>
        <FormField label={t('Cari akun tujuan', 'Search target account')}>
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('Nama pengguna atau domain…', 'Username or domain…')} />
        </FormField>
        <FormField label={t('Akun tujuan', 'Target account')} error={form.errors.account_id} required>
          <Select value={targetId} onChange={(e) => { form.setValue('account_id', e.target.value); form.setValue('parent_id', ''); }} placeholder={t('Pilih akun…', 'Choose an account…')}
            options={options.map((a) => ({ value: String(a.id), label: `${a.username} · ${a.primary_domain}` }))} />
        </FormField>
        {needsParent && (
          <FormField label={t('Di bawah website', 'Under website')} hint={t('Website milik akun tujuan.', 'A website of the target account.')} error={form.errors.parent_id} required>
            <Select value={form.values.parent_id} onChange={(e) => form.setValue('parent_id', e.target.value)} placeholder={targetId ? t('Pilih website…', 'Choose a website…') : t('Pilih akun dulu', 'Choose an account first')}
              options={parents.map((p) => ({ value: String(p.id), label: p.name }))} disabled={!targetId} />
          </FormField>
        )}
        {domain.type !== 'alias' && (
          <>
            <FormField label={t('Folder dokumen baru', 'New document root')} hint={t('Kosongkan untuk memakai folder bawaan.', 'Leave empty for the default folder.')} error={form.errors.document_root} optional>
              <Input mono prefix="~/" {...form.bind('document_root')} />
            </FormField>
            <Switch {...form.bindCheck('move_files')} label={t('Pindahkan juga file website', 'Also move the website files')}
              description={t('Jika mati, akun tujuan mendapat folder kosong dan file lama tetap di akun asal.', 'If off, the target gets an empty folder and the old files stay in the source account.')} />
          </>
        )}
      </div>
    </FormDialog>
  );
}
