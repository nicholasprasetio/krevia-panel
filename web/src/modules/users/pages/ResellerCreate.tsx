import { Store } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, ErrorState, PageHeader, PageLoader, Section, SectionStack } from '@/components/ui';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApiMutation } from '@/lib/query';
import { base, useResellerMeta, type ResellerLimits } from '../api';
import { LimitsFields, PermissionEditor } from '../components/ResellerFields';
import { createBody, RevealPasswordDialog, showWarnings, useUserForm, UserFields, type RevealInfo } from '../components/UserForms';

const DEFAULT_LIMITS: ResellerLimits = { max_accounts: 10, disk_mb: 20480, bandwidth_mb: 204800, overselling: false, allowed_packages: [] };

export default function ResellerCreate() {
  const navigate = useNavigate();
  const metaQ = useResellerMeta();
  const meta = metaQ.data;
  const form = useUserForm();
  const [limits, setLimits] = useState<ResellerLimits>(DEFAULT_LIMITS);
  const [perms, setPerms] = useState<string[] | null>(null);
  const [limitErrors, setLimitErrors] = useState<Record<string, string | undefined>>({});
  const [done, setDone] = useState<{ id: number; info: RevealInfo } | null>(null);
  const create = useApiMutation<Record<string, unknown>, any>({
    url: base('resellers'),
    invalidate: [base('resellers')],
    errorToast: false,
    success: (res) => (res?.generated_password ? null : { id: 'Berhasil membuat reseller', en: 'Reseller created successfully' }),
  });

  useEffect(() => {
    if (meta && perms === null) setPerms(meta.default_permissions);
  }, [meta, perms]);

  if (metaQ.isLoading) return <PageLoader />;
  if (metaQ.error || !meta) return <ErrorState error={metaQ.error} onRetry={() => metaQ.refetch()} />;

  const submit = form.handleSubmit(async (v) => {
    setLimitErrors({});
    try {
      const res = await create.mutateAsync(createBody(v, 'resellers', { limits, permissions: perms ?? meta.default_permissions }));
      showWarnings(res);
      if (res?.generated_password) setDone({ id: res.id, info: { username: res.username ?? v.username, password: res.generated_password, emailed: v.welcome_email === 'credentials' } });
      else navigate(adminPath(`resellers/${res.id}`));
    } catch (e) {
      const f = (e as { fields?: Record<string, string> }).fields;
      if (f) setLimitErrors(f);
      throw e;
    }
  });

  return (
    <div className="grid gap-6 pb-8">
      <PageHeader
        icon={Store}
        back={{ to: adminPath('resellers'), label: t('Semua reseller', 'All resellers') }}
        title={t('Tambah reseller', 'Add reseller')}
        description={t('Reseller bisa membuat pelanggan dan akun hosting sendiri, selama masih dalam batas dan hak akses di bawah ini.', 'A reseller can create their own customers and hosting accounts, as long as they stay within the limits and permissions below.')}
      />
      <form onSubmit={submit} noValidate>
        <SectionStack>
          <Section title={t('Akun dan profil', 'Account and profile')} description={t('Data login dan kontak reseller.', 'Login and contact details of the reseller.')}>
            <UserFields form={form} kind="resellers" mode="create" />
          </Section>
          <Section title={t('Batas sumber daya', 'Resource limits')} description={t('Jatah total untuk semua akun hosting reseller ini. Bisa diubah kapan saja.', 'Total allowance for all of this reseller\'s hosting accounts. Can be changed any time.')}>
            <LimitsFields value={limits} onChange={(p) => setLimits((l) => ({ ...l, ...p }))} errors={{ ...limitErrors }} packages={meta.packages} />
          </Section>
          <Section title={t('Hak akses', 'Permissions')} description={t('Mulai dari pengaturan bawaan, lalu sesuaikan.', 'Start from the defaults, then adjust.')}>
            <PermissionEditor value={perms ?? meta.default_permissions} onChange={setPerms} meta={meta} />
          </Section>
        </SectionStack>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <Button variant="outline" to={adminPath('resellers')}>{t('Batal', 'Cancel')}</Button>
          <Button type="submit" loading={form.submitting}>{t('Buat reseller', 'Create reseller')}</Button>
        </div>
      </form>
      <RevealPasswordDialog info={done?.info ?? null} onClose={() => { const id = done?.id; setDone(null); if (id) navigate(adminPath(`resellers/${id}`)); }} />
    </div>
  );
}
