import { ArrowLeft, Mail, ShieldCheck, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Alert, Button, Dialog, FormField, Input, Select, Skeleton } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import type { DnsZone, Preset } from '../api';

/** Quick-add presets (Google Workspace, Microsoft 365, DMARC, ...). */
export default function PresetsDialog({
  open,
  onOpenChange,
  zone,
  base,
  initialKey,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  zone: DnsZone;
  base: string;
  initialKey?: string | null;
}) {
  const zoneBase = `${base}/zones/${zone.id}`;
  const { data, isLoading } = useApi<{ items: Preset[] }>(open ? `${zoneBase}/presets` : null);
  const [picked, setPicked] = useState<Preset | null>(null);
  const [params, setParams] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<string[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setPicked(null);
      setParams({});
      setErrors({});
      setNotes(null);
      setFailure(null);
    }
  }, [open]);

  useEffect(() => {
    if (open && initialKey && data) {
      const p = data.items.find((x) => x.key === initialKey);
      if (p) choose(p);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialKey, data]);

  function choose(p: Preset) {
    setPicked(p);
    const init: Record<string, string> = {};
    for (const par of p.params) init[par.key] = par.options?.[0] && par.key === 'policy' ? 'none' : '';
    setParams(init);
    setErrors({});
    setFailure(null);
  }

  const apply = useApiMutation<{ key: string; params: Record<string, string> }, { ok: boolean; added: number[]; notes: string[] }>({
    method: 'POST',
    url: (x) => `${zoneBase}/presets/${x.key}`,
    body: (x) => ({ params: x.params }),
    invalidate: [`${zoneBase}/records`, `${base}/zones`, `${zoneBase}/health`],
    errorToast: false,
  });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!picked) return;
    const missing: Record<string, string> = {};
    for (const par of picked.params) if (par.required && !params[par.key]?.trim()) missing[par.key] = t('Wajib diisi', 'Required');
    if (Object.keys(missing).length) return setErrors(missing);
    setFailure(null);
    try {
      const res = await apply.mutateAsync({ key: picked.key, params });
      toast.success(t(`Berhasil menambah ${res.added.length} record`, `Added ${res.added.length} records`));
      if (res.notes?.length) setNotes(res.notes);
      else onOpenChange(false);
    } catch (ex) {
      if (ex instanceof ApiError && Object.keys(ex.fields ?? {}).length) setErrors(ex.fields as Record<string, string>);
      else setFailure(errorMessage(ex));
    }
  }

  const icon = (k: string) => (k.includes('mail') || k.includes('workspace') || k.includes('365') ? Mail : k.includes('dmarc') || k.includes('caa') ? ShieldCheck : Sparkles);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      icon={Sparkles}
      size="lg"
      title={picked ? picked.label : t('Pengaturan siap pakai', 'Quick setups')}
      description={picked ? zone.name : t('Pilih layanan, record yang diperlukan ditambahkan otomatis.', 'Pick a service and the needed records are added for you.')}
    >
      {notes ? (
        <div className="grid gap-4">
          <Alert tone="success" title={t('Selesai ditambahkan', 'Added')}>
            <ul className="list-disc pl-5">
              {notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </Alert>
          <div className="flex justify-end">
            <Button onClick={() => onOpenChange(false)}>{t('Tutup', 'Close')}</Button>
          </div>
        </div>
      ) : !picked ? (
        isLoading ? (
          <div className="grid gap-3">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {data?.items.map((p) => {
              const Icon = icon(p.key);
              return (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => choose(p)}
                  className="flex gap-3 rounded-lg border border-line bg-surface p-3 text-left transition hover:border-primary hover:bg-primary-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <Icon className="mt-0.5 size-5 shrink-0 text-primary-text" aria-hidden />
                  <span className="grid gap-0.5">
                    <span className="text-sm font-semibold text-fg">{p.label}</span>
                    <span className="text-xs text-fg-muted">{p.description}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )
      ) : (
        <form onSubmit={submit} className="grid gap-4">
          <p className="text-sm text-fg-muted">{picked.description}</p>
          {failure && (
            <Alert tone="danger" title={t('Belum bisa dipasang', 'Could not be applied')}>
              {failure}
            </Alert>
          )}
          {picked.replaces_mx && (
            <Alert tone="warning" title={t('MX lama akan diganti', 'Existing MX will be replaced')}>
              {t('Email akan mengalir ke layanan ini. Pastikan kotak surat sudah disiapkan di sana, atau email masuk bisa terlewat.', 'Mail will flow to this service. Make sure mailboxes are ready there, or incoming mail may be missed.')}
            </Alert>
          )}
          {picked.params.map((par) => (
            <FormField key={par.key} label={par.label} error={errors[par.key]} required={par.required} optional={!par.required && !/\((opsional|optional)\)/i.test(par.label)}>
              {par.options ? (
                <Select
                  value={params[par.key] ?? ''}
                  onChange={(e) => setParams({ ...params, [par.key]: e.target.value })}
                  options={par.options.map((o) => ({
                    value: o,
                    label:
                      o === 'none' ? t('none — hanya pantau (aman untuk mulai)', 'none — monitor only (safe to start)') : o === 'quarantine' ? t('quarantine — masukkan ke spam', 'quarantine — send to spam') : o === 'reject' ? t('reject — tolak email palsu', 'reject — refuse forged mail') : o,
                  }))}
                />
              ) : (
                <Input mono placeholder={par.placeholder ?? ''} value={params[par.key] ?? ''} onChange={(e) => setParams({ ...params, [par.key]: e.target.value })} />
              )}
            </FormField>
          ))}
          <div className="flex flex-wrap justify-between gap-2">
            <Button type="button" variant="ghost" icon={ArrowLeft} onClick={() => setPicked(null)}>
              {t('Kembali', 'Back')}
            </Button>
            <Button type="submit" loading={apply.isPending}>
              {t('Tambahkan record', 'Add records')}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
