import { Copy, ExternalLink, FlaskConical, Settings, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, EmptyState, FormDialog, FormField, Input } from '@/components/ui';
import { t } from '@/lib/i18n';
import { hostingPath } from '@/lib/modules';
import { useApiMutation } from '@/lib/query';
import { appsBase, type Install, type InstallDetail, type JobRes } from '../../api';
import { InstallStatus } from '../InstallStatus';
import type { WpCtx } from './types';

export function StagingTab({ ctx, detail, onDelete }: { ctx: WpCtx; detail: InstallDetail; onDelete: (i: Install) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('staging');
  const [err, setErr] = useState('');
  const clone = useApiMutation<{ name: string }, JobRes>({
    url: `${ctx.wp}/staging`,
    invalidate: [`${appsBase(ctx.accountId)}/installs`],
    errorToast: false,
  });
  const canClone = !detail.is_staging && detail.status === 'ready';

  async function submit() {
    setErr('');
    const n = name.trim().toLowerCase();
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(n)) return setErr(t('Gunakan huruf kecil, angka dan minus (mis. staging).', 'Use lowercase letters, numbers and dashes (e.g. staging).'));
    try {
      const res = await clone.mutateAsync({ name: n });
      setOpen(false);
      ctx.watchJob({ id: res.job.id, title: t('Membuat salinan staging', 'Creating staging copy'), success: t('Staging siap dipakai', 'Staging is ready') });
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="grid gap-4">
      <Alert tone="info" icon={FlaskConical} title={t('Staging = salinan aman untuk bereksperimen', 'Staging = a safe copy to experiment on')}>
        {t('Coba tema, plugin atau pembaruan besar di salinan terpisah (subdomain sendiri dan database sendiri) tanpa mengganggu situs asli. Mesin pencari tidak mengindeks salinan ini.', 'Try themes, plugins or big updates on a separate copy (own subdomain and database) without touching the live site. Search engines do not index it.')}
      </Alert>
      <Card>
        <CardHeader
          title={t('Salinan staging', 'Staging copies')}
          icon={FlaskConical}
          actions={canClone ? <Button icon={Copy} onClick={() => setOpen(true)}>{t('Buat staging', 'Create staging')}</Button> : undefined}
        />
        <CardContent>
          {detail.is_staging ? (
            <p className="text-sm text-fg-muted">{t('Ini sendiri adalah salinan staging; salinan dari salinan tidak bisa dibuat.', 'This is a staging copy itself; copies of copies are not supported.')}</p>
          ) : detail.staging.length === 0 ? (
            <EmptyState compact icon={FlaskConical} title={t('Belum ada staging', 'No staging copy yet')} description={t('Buat salinan dalam beberapa menit: file, database dan subdomain disiapkan otomatis.', 'Create a copy in a few minutes: files, database and subdomain are prepared for you.')} action={<Button icon={Copy} onClick={() => setOpen(true)}>{t('Buat staging', 'Create staging')}</Button>} />
          ) : (
            <ul className="divide-y divide-line">
              {detail.staging.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-fg">{s.domain}</div>
                    <div className="text-xs text-fg-muted">{s.title}</div>
                  </div>
                  <Badge tone="info" size="sm">Staging</Badge>
                  <InstallStatus install={s} />
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" icon={ExternalLink} href={s.url} disabled={s.status !== 'ready'}>{t('Buka', 'Open')}</Button>
                    <Button size="sm" variant="secondary" icon={Settings} to={hostingPath(ctx.accountId, `apps/installs/${s.id}`)} disabled={s.status !== 'ready'}>{t('Kelola', 'Manage')}</Button>
                    <Button size="sm" variant="danger-outline" icon={Trash2} disabled={s.status !== 'ready' && s.status !== 'failed'} onClick={() => onDelete(s)}>{t('Hapus', 'Delete')}</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <FormDialog
        open={open}
        onOpenChange={(o) => { setOpen(o); if (!o) setErr(''); }}
        icon={Copy}
        title={t('Buat salinan staging', 'Create staging copy')}
        description={t('Menyalin seluruh file dan database situs ini ke subdomain baru.', 'Copies every file and the database of this site to a new subdomain.')}
        submitLabel={t('Buat staging', 'Create staging')}
        submitting={clone.isPending}
        onSubmit={submit}
      >
        <div className="grid gap-4">
          <FormField label={t('Nama subdomain', 'Subdomain name')} error={err} hint={t('Memakai 1 subdomain, 1 database dan ruang disk seukuran situs ini.', 'Uses 1 subdomain, 1 database and as much disk space as this site.')} required>
            <Input mono suffix={`.${detail.domain}`} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </FormField>
        </div>
      </FormDialog>
    </div>
  );
}
