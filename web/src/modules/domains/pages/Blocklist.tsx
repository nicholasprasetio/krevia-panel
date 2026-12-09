import { CheckCircle2, Plus, ShieldAlert, ShieldCheck, ShieldX, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, confirm, DataTable, FormDialog, FormField, Input, PageHeader, RadioGroup, Select, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApiMutation, useListQuery } from '@/lib/query';
import { isApiError } from '@/lib/api';
import { useForm } from '@/lib/useForm';
import { looksLikeDomain } from '../api';

interface Entry { id: number; pattern: string; kind: 'domain' | 'exact' | 'keyword'; reason: string; builtin: boolean; created_by: string | number | null; created_at: string }
interface Reserved { exact: string[]; domain: string[]; suffix: string[] }
interface CheckRes { name: string; blocked: boolean; match: { source: 'blocklist' | 'reserved'; pattern: string; kind: string; reason: string } | null }

const API = '/api/admin/domains/blocklist';
const KIND_LABEL: Record<string, [string, string]> = { domain: ['Domain & subdomain', 'Domain & subdomains'], exact: ['Persis', 'Exact'], keyword: ['Kata kunci', 'Keyword'] };

export default function Blocklist() {
  const list = useListQuery<Entry>(API, { perPage: 25, kind: '' });
  const reserved = (list.data as { reserved?: Reserved } | undefined)?.reserved;
  const [adding, setAdding] = useState(false);
  const del = useApiMutation<Entry>({ method: 'DELETE', url: (e) => `${API}/${e.id}`, invalidate: [API], success: { id: 'Berhasil menghapus dari daftar blokir', en: 'Removed from the blocklist' } });

  const columns: Column<Entry>[] = [
    { key: 'pattern', header: t('Pola', 'Pattern'), primary: true, render: (e) => <span className="font-mono text-sm font-medium">{e.pattern}</span> },
    { key: 'kind', header: t('Jenis', 'Kind'), render: (e) => <Badge tone={e.kind === 'keyword' ? 'warning' : 'info'} outline>{t(...KIND_LABEL[e.kind])}</Badge> },
    { key: 'reason', header: t('Alasan', 'Reason'), hideBelowLg: true, render: (e) => <span className="text-fg-muted">{e.reason || '–'}</span> },
    { key: 'builtin', header: t('Sumber', 'Source'), hideBelowLg: true, render: (e) => (e.builtin ? <Badge tone="neutral">{t('Bawaan', 'Built-in')}</Badge> : <Badge tone="primary">{t('Ditambahkan', 'Added')}</Badge>) },
  ];

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader
        icon={ShieldAlert}
        title={t('Daftar blokir domain', 'Domain blocklist')}
        description={t('Cegah pelanggan mendaftarkan domain yang meniru bank, dompet digital, instansi pemerintah, atau merek terkenal.', 'Stop customers from registering domains that imitate banks, e-wallets, government bodies or well-known brands.')}
        actions={<Button icon={Plus} onClick={() => setAdding(true)}>{t('Tambah pola', 'Add pattern')}</Button>}
      />
      <CheckCard />
      <Tabs defaultValue="list">
        <TabsList>
          <TabsTrigger value="list" count={list.total || undefined}>{t('Daftar blokir', 'Blocklist')}</TabsTrigger>
          <TabsTrigger value="reserved">{t('Nama yang dicadangkan', 'Reserved names')}</TabsTrigger>
        </TabsList>
        <TabsContent value="list" className="pt-6">
          <DataTable
            list={list}
            columns={columns}
            searchable
            searchPlaceholder={t('Cari pola atau alasan…', 'Search pattern or reason…')}
            toolbar={
              <Select aria-label={t('Jenis', 'Kind')} className="min-w-36 flex-1 basis-36 sm:flex-none sm:w-52" value={String(list.params.kind ?? '')} onChange={(e) => list.setParams({ kind: e.target.value })}
                  options={[{ value: '', label: t('Semua jenis', 'All kinds') }, ...Object.entries(KIND_LABEL).map(([k, [id, en]]) => ({ value: k, label: { id, en } }))]} />
            }
            rowActions={(e) => [{
              label: t('Hapus dari daftar', 'Remove from list'), icon: Trash2, danger: true,
              onSelect: () => void confirm({
                title: t(`Hapus ${e.pattern} dari daftar blokir?`, `Remove ${e.pattern} from the blocklist?`),
                description: e.builtin
                  ? t('Ini entri bawaan. Setelah dihapus, pelanggan bisa mendaftarkan nama ini. Entri bawaan tidak ditambahkan kembali.', 'This is a built-in entry. Once removed, customers can register this name. Built-in entries are not re-added.')
                  : t('Pelanggan akan bisa mendaftarkan nama ini.', 'Customers will be able to register this name.'),
                danger: true, confirmLabel: t('Hapus', 'Remove'), onConfirm: () => del.mutateAsync(e),
              }),
            }]}
            empty={{ icon: ShieldCheck, title: t('Daftar blokir kosong', 'The blocklist is empty'), description: t('Tambahkan nama domain atau kata kunci yang tidak boleh didaftarkan pelanggan.', 'Add domain names or keywords that customers may not register.'), action: <Button icon={Plus} onClick={() => setAdding(true)}>{t('Tambah pola', 'Add pattern')}</Button> }}
          />
        </TabsContent>
        <TabsContent value="reserved" className="pt-6">
          <ReservedView reserved={reserved} />
        </TabsContent>
      </Tabs>
      <AddDialog open={adding} onOpenChange={setAdding} />
    </div>
  );
}

function CheckCard() {
  const [name, setName] = useState('');
  const check = useApiMutation<{ name: string }, CheckRes>({ url: `${API}/check`, errorToast: false });
  const r = check.data;
  const err = check.error as (Error & { fields?: Record<string, string> }) | null;
  return (
    <Card>
      <CardHeader title={t('Cek sebuah nama', 'Check a name')} description={t('Lihat apakah nama domain akan ditolak untuk pelanggan.', 'See whether a domain name would be rejected for customers.')} />
      <CardContent className="grid gap-3">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) check.mutate({ name: name.trim() }); }}>
          <Input aria-label={t('Nama domain', 'Domain name')} mono placeholder="login.bca.co.id" value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="off" spellCheck={false} />
          <Button type="submit" variant="secondary" loading={check.isPending} className="shrink-0">{t('Cek', 'Check')}</Button>
        </form>
        {err && <Alert tone="danger">{err.fields?.name ?? err.message}</Alert>}
        {r && (r.blocked ? (
          <Alert tone="danger" icon={ShieldX} title={t(`${r.name} diblokir`, `${r.name} is blocked`)}>
            {r.match?.source === 'reserved' ? t('Nama dicadangkan sistem dan tidak bisa dihapus: ', 'Reserved by the system and cannot be removed: ') : t('Cocok dengan daftar blokir: ', 'Matches the blocklist: ')}
            <span className="font-mono">{r.match?.pattern}</span>{r.match?.reason ? ` (${r.match.reason})` : ''}
          </Alert>
        ) : (
          <Alert tone="success" icon={CheckCircle2} title={t(`${r.name} boleh didaftarkan`, `${r.name} is allowed`)} />
        ))}
      </CardContent>
    </Card>
  );
}

function ReservedView({ reserved }: { reserved?: Reserved }) {
  const groups: { title: string; hint: string; items: string[] }[] = [
    { title: t('Nama persis', 'Exact names'), hint: t('Hanya nama ini yang dicadangkan.', 'Only these exact names are reserved.'), items: reserved?.exact ?? [] },
    { title: t('Domain & turunannya', 'Domains & their subdomains'), hint: t('Termasuk hostname server ini.', 'Includes this server’s hostname.'), items: reserved?.domain ?? [] },
    { title: t('Akhiran khusus', 'Special-use suffixes'), hint: t('Akhiran jaringan internal yang tidak valid di internet.', 'Internal network suffixes that are not valid on the internet.'), items: reserved?.suffix ?? [] },
  ];
  return (
    <div className="grid gap-4">
      <Alert tone="info">{t('Nama yang dicadangkan dilindungi sistem dan tidak bisa dihapus dari sini.', 'Reserved names are protected by the system and cannot be removed here.')}</Alert>
      <div className="grid gap-4 lg:grid-cols-3">
        {groups.map((g) => (
          <Card key={g.title}>
            <CardHeader title={g.title} description={g.hint} />
            <CardContent className="flex flex-wrap gap-1.5">
              {g.items.length ? g.items.map((i) => <Badge key={i} tone="neutral" className="font-mono">{i}</Badge>) : <span className="text-sm text-fg-subtle">–</span>}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

function AddDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const form = useForm({ pattern: '', kind: 'domain', reason: '' }, {
    validate: (x) => {
      const p = x.pattern.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
      if (!p) return { pattern: { id: 'Isi pola yang ingin diblokir.', en: 'Enter the pattern to block.' } };
      if (x.kind === 'keyword') return { pattern: !/^[a-z0-9-]{3,63}$/.test(p) && { id: 'Kata kunci hanya boleh huruf kecil, angka dan minus (3-63 karakter).', en: 'A keyword may only contain lowercase letters, digits and dashes (3-63 characters).' } };
      return { pattern: !looksLikeDomain(p) && { id: 'Untuk jenis ini isi nama domain lengkap, mis. bca.co.id. Untuk satu kata, pilih “Mengandung kata kunci”.', en: 'For this kind enter a full domain name, e.g. bca.co.id. For a single word, choose “Contains keyword”.' } };
    },
  });
  const keyword = form.values.kind === 'keyword';
  const add = useApiMutation({ url: API, invalidate: [API], errorToast: false, success: { id: 'Berhasil menambahkan ke daftar blokir', en: 'Added to the blocklist' } });
  const close = (v: boolean) => { onOpenChange(v); if (!v) form.reset(); };
  return (
    <FormDialog
      open={open}
      onOpenChange={close}
      icon={ShieldAlert}
      title={t('Tambah ke daftar blokir', 'Add to blocklist')}
      submitLabel={t('Tambahkan', 'Add')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        try {
          await add.mutateAsync({ pattern: v.pattern.trim(), kind: v.kind, reason: v.reason.trim() });
        } catch (e) {
          // "Already on the list" / "invalid pattern" belong under the pattern field, not in a toast.
          if (isApiError(e) && (e.status === 409 || e.status === 400) && !Object.keys(e.fields).length) {
            form.setError('pattern', e.message);
            return;
          }
          throw e;
        }
        close(false);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Pola', 'Pattern')} hint={keyword ? t('Satu kata, mis. klikbca. Huruf kecil, angka dan minus.', 'One word, e.g. klikbca. Lowercase letters, digits and dashes.') : t('Nama domain lengkap tanpa http:// atau www, mis. bca.co.id.', 'A full domain name without http:// or www, e.g. bca.co.id.')} error={form.errors.pattern} required>
          <Input mono autoFocus placeholder={keyword ? 'klikbca' : 'bca.co.id'} autoCapitalize="off" spellCheck={false} {...form.bind('pattern')} />
        </FormField>
        <FormField label={t('Cara mencocokkan', 'How to match')} error={form.errors.kind}>
          <RadioGroup
            value={form.values.kind}
            onValueChange={(v) => { form.setValue('kind', v); form.clearErrors(); }}
            options={[
              { value: 'domain', label: t('Domain & semua subdomain', 'Domain & all subdomains'), description: t('bca.co.id juga memblokir login.bca.co.id', 'bca.co.id also blocks login.bca.co.id') },
              { value: 'exact', label: t('Hanya nama persis', 'Exact name only'), description: t('Tidak memblokir subdomainnya.', 'Does not block its subdomains.') },
              { value: 'keyword', label: t('Mengandung kata kunci', 'Contains keyword'), description: t('Memblokir nama apa pun yang memuat kata ini, mis. “klikbca”.', 'Blocks any name that contains this word, e.g. “klikbca”.') },
            ]}
          />
        </FormField>
        <FormField label={t('Alasan', 'Reason')} optional error={form.errors.reason}>
          <Input maxLength={200} placeholder={t('Mis. meniru bank', 'e.g. imitates a bank')} {...form.bind('reason')} />
        </FormField>
      </div>
    </FormDialog>
  );
}
