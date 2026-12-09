import { Download, Eye, FileKey2, FilePlus2, KeyRound, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Button, CodeBlock, confirm, DataTable, Dialog, ErrorState, FormDialog, FormField, Input, PageHeader, PageLoader, Select, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { COUNTRY_RE, type Csr, type SslKey } from '../api';

const CN_RE = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i;
import { NamesList } from '../components/common';

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/x-pem-file' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export default function KeysAndCsr() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/ssl`;
  const keys = useListQuery<SslKey>(`${base}/keys`, { perPage: 50 });
  const csrs = useListQuery<Csr>(`${base}/csrs`, { perPage: 50 });
  const [tab, setTab] = useState('keys');
  const [newKey, setNewKey] = useState(false);
  const [newCsr, setNewCsr] = useState<{ open: boolean; keyId?: number }>({ open: false });
  const [secret, setSecret] = useState<{ name: string; pem: string; kind: 'key' } | null>(null);
  const [csrResult, setCsrResult] = useState<Csr | null>(null);
  const [csrId, setCsrId] = useState<number | null>(null);

  const delKey = useApiMutation<SslKey>({ method: 'DELETE', url: (k) => `${base}/keys/${k.id}`, invalidate: [base], success: { id: 'Berhasil menghapus kunci', en: 'Key deleted' } });
  const delCsr = useApiMutation<Csr>({ method: 'DELETE', url: (c) => `${base}/csrs/${c.id}`, invalidate: [base], success: { id: 'Berhasil menghapus CSR', en: 'CSR deleted' } });

  const keyColumns: Column<SslKey>[] = [
    { key: 'name', header: t('Nama', 'Name'), primary: true, render: (k) => <span className="font-medium">{k.name}</span> },
    { key: 'key_bits', header: t('Jenis', 'Type'), render: (k) => `${k.key_type.toUpperCase()} ${k.key_bits}` },
    { key: 'fingerprint', header: t('Sidik jari', 'Fingerprint'), mono: true, hideBelowLg: true, render: (k) => <span className="text-xs">{k.fingerprint.slice(0, 23)}…</span> },
    { key: 'csr_count', header: 'CSR', align: 'right', render: (k) => k.csr_count },
    { key: 'created_at', header: t('Dibuat', 'Created'), hideBelowLg: true, render: (k) => formatDateTime(k.created_at) },
  ];
  const csrColumns: Column<Csr>[] = [
    { key: 'common_name', header: 'Common name', primary: true, render: (c) => <span className="font-medium">{c.common_name}</span> },
    { key: 'names', header: t('Nama tambahan', 'Extra names'), hideBelowLg: true, render: (c) => (c.names?.length ? <NamesList names={c.names} /> : '-') },
    { key: 'organization', header: t('Organisasi', 'Organization'), hideBelowLg: true, render: (c) => c.organization || '-' },
    { key: 'created_at', header: t('Dibuat', 'Created'), render: (c) => formatDateTime(c.created_at) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={KeyRound}
        title={t('Kunci & CSR', 'Keys & CSR')}
        description={t('Buat kunci pribadi dan CSR untuk membeli sertifikat dari penerbit lain. Untuk SSL gratis Anda tidak memerlukan ini.', 'Generate a private key and CSR to buy a certificate from another issuer. You do not need this for free SSL.')}
        back={{ to: hostingPath(accountId, 'ssl'), label: t('Status SSL/TLS', 'SSL/TLS Status') }}
        actions={
          tab === 'keys' ? (
            <Button icon={Plus} onClick={() => setNewKey(true)}>{t('Buat kunci', 'Generate key')}</Button>
          ) : (
            <Button icon={Plus} onClick={() => setNewCsr({ open: true })}>{t('Buat CSR', 'Create CSR')}</Button>
          )
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="keys" count={keys.total}>{t('Kunci pribadi', 'Private keys')}</TabsTrigger>
          <TabsTrigger value="csrs" count={csrs.total}>CSR</TabsTrigger>
        </TabsList>
        <TabsContent value="keys" className="pt-6">
          <DataTable
            list={keys}
            columns={keyColumns}
            hidePagination
            rowActions={(k) => [
              { label: t('Buat CSR dengan kunci ini', 'Create CSR with this key'), icon: FilePlus2, onSelect: () => { setTab('csrs'); setNewCsr({ open: true, keyId: k.id }); } },
              {
                label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
                onSelect: () => void confirm({
                  title: t(`Hapus kunci ${k.name}?`, `Delete key ${k.name}?`),
                  description: k.csr_count > 0
                    ? t(`${k.csr_count} CSR yang memakai kunci ini ikut terhapus. Sertifikat yang dibeli dengan CSR tersebut tidak bisa dipasang lagi tanpa kunci ini.`, `${k.csr_count} CSR(s) using this key are deleted too. Certificates bought with those CSRs can no longer be installed without this key.`)
                    : t('Kunci yang dihapus tidak bisa dikembalikan.', 'A deleted key cannot be recovered.'),
                  danger: true, confirmLabel: t('Hapus kunci', 'Delete key'), typeToConfirm: k.name,
                  onConfirm: () => delKey.mutateAsync(k),
                }),
              },
            ]}
            empty={{
              icon: KeyRound,
              title: t('Belum ada kunci pribadi', 'No private keys yet'),
              description: t('Kunci pribadi dibuat di server, jadi tidak pernah keluar sebelum Anda mengunduhnya. Buat satu untuk memulai CSR.', 'Private keys are generated on the server and never leave it before you download them. Generate one to start a CSR.'),
              action: <Button icon={Plus} onClick={() => setNewKey(true)}>{t('Buat kunci', 'Generate key')}</Button>,
            }}
          />
        </TabsContent>
        <TabsContent value="csrs" className="pt-6">
          <DataTable
            list={csrs}
            columns={csrColumns}
            hidePagination
            onRowClick={(c) => setCsrId(c.id)}
            rowActions={(c) => [
              { label: t('Lihat CSR', 'View CSR'), icon: Eye, onSelect: () => setCsrId(c.id) },
              {
                label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
                onSelect: () => void confirm({
                  title: t(`Hapus CSR ${c.common_name}?`, `Delete CSR ${c.common_name}?`),
                  description: t('Kunci pribadinya tetap tersimpan. CSR yang sudah dikirim ke penerbit tetap bisa dipakai di sisi mereka.', 'Its private key is kept. A CSR already sent to an issuer stays valid on their side.'),
                  danger: true, confirmLabel: t('Hapus CSR', 'Delete CSR'),
                  onConfirm: () => delCsr.mutateAsync(c),
                }),
              },
            ]}
            empty={{
              icon: FileKey2,
              title: t('Belum ada CSR', 'No CSRs yet'),
              description: t('CSR adalah berkas permintaan yang Anda kirim ke penerbit sertifikat. Setelah sertifikat terbit, pasang di halaman Sertifikat.', 'A CSR is the request file you send to a certificate issuer. Once the certificate is issued, install it on the Certificates page.'),
              action: <Button icon={Plus} onClick={() => setNewCsr({ open: true })}>{t('Buat CSR', 'Create CSR')}</Button>,
            }}
          />
        </TabsContent>
      </Tabs>

      <GenerateKeyDialog base={base} open={newKey} onOpenChange={setNewKey} onCreated={(k) => setSecret({ name: k.name, pem: k.private_key ?? '', kind: 'key' })} />
      <CreateCsrDialog base={base} keys={keys.items} open={newCsr.open} initialKeyId={newCsr.keyId} onOpenChange={(o) => setNewCsr({ open: o })} onCreated={setCsrResult} />
      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
      <CsrResultDialog accountId={accountId} csr={csrResult} onClose={() => setCsrResult(null)} />
      <CsrViewDialog base={base} csrId={csrId} onClose={() => setCsrId(null)} />
    </div>
  );
}

function GenerateKeyDialog({ base, open, onOpenChange, onCreated }: { base: string; open: boolean; onOpenChange: (v: boolean) => void; onCreated: (k: SslKey) => void }) {
  const form = useForm({ name: '', bits: 2048 }, {
    validate: (v) => ({ name: (!v.name.trim() ? { id: 'Wajib diisi', en: 'Required' } : v.name.trim().length > 60 && { id: 'Maksimal 60 karakter', en: 'At most 60 characters' }) }),
  });
  const create = useApiMutation<any, SslKey>({ url: `${base}/keys`, invalidate: [base], errorToast: false });
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { onOpenChange(o); if (!o) form.reset(); }}
      icon={KeyRound}
      title={t('Buat kunci pribadi', 'Generate a private key')}
      submitLabel={t('Buat kunci', 'Generate key')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const res = await create.mutateAsync({ name: v.name.trim(), bits: Number(v.bits) });
        onOpenChange(false);
        form.reset();
        onCreated(res);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Nama kunci', 'Key name')} hint={t('Contoh: toko-2026', 'Example: shop-2026')} error={form.errors.name} required>
          <Input autoFocus maxLength={60} {...form.bind('name')} />
        </FormField>
        <FormField label={t('Panjang kunci', 'Key size')} hint={t('2048 sudah aman dan paling kompatibel.', '2048 is secure and the most compatible.')} error={form.errors.bits}>
          <Select value={String(form.values.bits)} onChange={(e) => form.setValue('bits', Number(e.target.value))} options={['2048', '3072', '4096'].map((x) => ({ value: x, label: `RSA ${x}` }))} />
        </FormField>
      </div>
    </FormDialog>
  );
}

function SecretDialog({ secret, onClose }: { secret: { name: string; pem: string } | null; onClose: () => void }) {
  return (
    <Dialog
      open={secret !== null}
      onOpenChange={(o) => !o && onClose()}
      tone="warning"
      size="lg"
      title={t('Simpan kunci pribadi Anda sekarang', 'Save your private key now')}
      description={secret?.name}
      dismissable={false}
      footer={
        <>
          <Button variant="outline" icon={Download} onClick={() => secret && downloadText(`${secret.name}.key`, secret.pem)}>{t('Unduh .key', 'Download .key')}</Button>
          <Button onClick={onClose}>{t('Sudah saya simpan', 'I have saved it')}</Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Alert tone="warning">{t('Kunci pribadi hanya ditampilkan sekali ini. Jangan bagikan kepada siapa pun. Panel tetap menyimpan salinannya di server untuk pemasangan sertifikat.', 'The private key is shown only this once. Never share it. The panel keeps a copy on the server for certificate installation.')}</Alert>
        <CodeBlock code={secret?.pem ?? ''} maxHeight="240px" />
      </div>
    </Dialog>
  );
}

function CreateCsrDialog({ base, keys, open, initialKeyId, onOpenChange, onCreated }: { base: string; keys: SslKey[]; open: boolean; initialKeyId?: number; onOpenChange: (v: boolean) => void; onCreated: (c: Csr) => void }) {
  const form = useForm({ common_name: '', names: '', key_id: 0, key_bits: 2048, organization: '', organization_unit: '', city: '', state: '', country: 'ID', email: '' }, {
    validate: (v) => ({
      common_name: !v.common_name.trim() ? { id: 'Wajib diisi', en: 'Required' } : !CN_RE.test(v.common_name.trim()) && { id: 'Isi nama domain, contoh tokoanda.id atau *.tokoanda.id', en: 'Enter a domain name, e.g. yourshop.id or *.yourshop.id' },
      names: v.names.split(/[\s,]+/).filter(Boolean).length > 20 && { id: 'Maksimal 20 nama', en: 'At most 20 names' },
      country: !!v.country.trim() && !COUNTRY_RE.test(v.country.trim()) && { id: 'Isi 2 huruf, contoh ID', en: 'Enter 2 letters, e.g. ID' },
    }),
  });
  useEffect(() => {
    if (open && initialKeyId) form.setValue('key_id', initialKeyId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialKeyId]);
  const create = useApiMutation<any, Csr>({ url: `${base}/csrs`, invalidate: [base], errorToast: false });
  const v = form.values;
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { onOpenChange(o); if (!o) form.reset(); }}
      icon={FilePlus2}
      size="xl"
      title={t('Buat CSR', 'Create a CSR')}
      description={t('Kirim CSR ke penerbit sertifikat. Setelah sertifikat terbit, pasang di halaman Sertifikat.', 'Send the CSR to your certificate issuer. Once issued, install the certificate on the Certificates page.')}
      submitLabel={t('Buat CSR', 'Create CSR')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (val) => {
        const body: any = { common_name: val.common_name.trim() };
        const names = val.names.split(/[\s,]+/).filter(Boolean);
        if (names.length) body.names = names;
        if (val.key_id) body.key_id = val.key_id; else body.key_bits = Number(val.key_bits);
        (['organization', 'organization_unit', 'city', 'state', 'country', 'email'] as const).forEach((k) => { if (String(val[k]).trim()) body[k] = String(val[k]).trim(); });
        const res = await create.mutateAsync(body);
        onOpenChange(false);
        form.reset();
        onCreated(res);
      })}
    >
      <div className="grid gap-4">
        <FormField label="Common name" hint={t('Domain utama, contoh: tokoanda.id atau *.tokoanda.id untuk wildcard', 'Main domain, e.g. yourshop.id or *.yourshop.id for wildcard')} error={form.errors.common_name} required>
          <Input autoFocus placeholder="tokoanda.id" {...form.bind('common_name')} />
        </FormField>
        <FormField label={t('Nama tambahan (SAN)', 'Additional names (SAN)')} hint={t('Pisahkan dengan koma atau spasi, contoh: www.tokoanda.id', 'Separate with commas or spaces, e.g. www.yourshop.id')} optional error={form.errors.names}>
          <Input {...form.bind('names')} />
        </FormField>
        <FormField label={t('Kunci pribadi', 'Private key')} error={form.errors.key_id ?? form.errors.key_bits}>
          <Select
            value={String(v.key_id)}
            onChange={(e) => form.setValue('key_id', Number(e.target.value))}
            options={[{ value: '0', label: t('Buat kunci baru (RSA 2048)', 'Generate a new key (RSA 2048)') }, ...keys.map((k) => ({ value: String(k.id), label: `${k.name} (RSA ${k.key_bits})` }))]}
          />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Organisasi', 'Organization')} optional error={form.errors.organization}><Input {...form.bind('organization')} /></FormField>
          <FormField label={t('Unit organisasi', 'Organization unit')} optional error={form.errors.organization_unit}><Input {...form.bind('organization_unit')} /></FormField>
          <FormField label={t('Kota', 'City')} optional error={form.errors.city}><Input {...form.bind('city')} /></FormField>
          <FormField label={t('Provinsi', 'State')} optional error={form.errors.state}><Input {...form.bind('state')} /></FormField>
          <FormField label={t('Negara', 'Country')} hint={t('2 huruf, contoh ID', '2 letters, e.g. ID')} optional error={form.errors.country}><Input maxLength={2} {...form.bind('country')} /></FormField>
          <FormField label="Email" optional error={form.errors.email}><Input type="email" {...form.bind('email')} /></FormField>
        </div>
      </div>
    </FormDialog>
  );
}

function CsrResultDialog({ accountId, csr, onClose }: { accountId: number; csr: Csr | null; onClose: () => void }) {
  return (
    <Dialog
      open={csr !== null}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={t('CSR berhasil dibuat', 'CSR created')}
      description={csr?.common_name}
      footer={
        <>
          <Button variant="outline" icon={Download} onClick={() => csr?.csr_pem && downloadText(`${csr.common_name.replace('*', 'wildcard')}.csr`, csr.csr_pem)}>{t('Unduh .csr', 'Download .csr')}</Button>
          <Button variant="outline" to={hostingPath(accountId, 'ssl/certificates?install')} onClick={onClose}>{t('Pasang sertifikat', 'Install certificate')}</Button>
          <Button onClick={onClose}>{t('Selesai', 'Done')}</Button>
        </>
      }
    >
      {csr && (
        <div className="grid gap-4">
          <Alert tone="info">{t('Kirim teks CSR di bawah ke penerbit sertifikat. Saat sertifikat sudah jadi, pasang di halaman Sertifikat; kunci yang cocok akan ditemukan otomatis.', 'Send the CSR text below to your certificate issuer. When the certificate is ready, install it on the Certificates page; the matching key is found automatically.')}</Alert>
          <CodeBlock code={csr.csr_pem ?? ''} title="CSR" maxHeight="220px" />
          {csr.private_key && (
            <>
              <Alert tone="warning">{t('Kunci baru dibuat untuk CSR ini. Simpan salinannya sekarang; kunci hanya ditampilkan sekali.', 'A new key was generated for this CSR. Save a copy now; the key is shown only once.')}</Alert>
              <CodeBlock code={csr.private_key} title={t('Kunci pribadi', 'Private key')} maxHeight="200px" />
              <div><Button size="sm" variant="outline" icon={Download} onClick={() => downloadText(`${csr.common_name.replace('*', 'wildcard')}.key`, csr.private_key!)}>{t('Unduh .key', 'Download .key')}</Button></div>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

function CsrViewDialog({ base, csrId, onClose }: { base: string; csrId: number | null; onClose: () => void }) {
  const q = useApi<Csr>(csrId ? `${base}/csrs/${csrId}` : null);
  const c = q.data;
  return (
    <Dialog
      open={csrId !== null}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={c?.common_name ?? 'CSR'}
      footer={
        <>
          {c?.csr_pem && <Button variant="outline" icon={Download} onClick={() => downloadText(`${c.common_name.replace('*', 'wildcard')}.csr`, c.csr_pem!)}>{t('Unduh .csr', 'Download .csr')}</Button>}
          <Button onClick={onClose}>{t('Tutup', 'Close')}</Button>
        </>
      }
    >
      {q.isLoading && <PageLoader />}
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {c && (
        <div className="grid gap-3">
          {c.names?.length > 0 && <NamesList names={c.names} max={20} />}
          <CodeBlock code={c.csr_pem ?? ''} maxHeight="260px" />
        </div>
      )}
    </Dialog>
  );
}
