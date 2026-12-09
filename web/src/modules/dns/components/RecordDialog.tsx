import { Globe } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Alert, FormDialog, FormField, Input, RadioGroup, Select, Textarea } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { RECORD_TYPES, TYPE_INFO, ttlLabel, typeLabel, type DnsMeta, type DnsRecord, type DnsZone } from '../api';

interface Values {
  type: string;
  name: string;
  content: string;
  target: string;
  priority: number | string;
  weight: number | string;
  port: number | string;
  flags: number | string;
  tag: string;
  value: string;
  ttl: number;
  customTtl: boolean;
}

const EMPTY: Values = { type: 'A', name: '', content: '', target: '', priority: 10, weight: 5, port: 5060, flags: 0, tag: 'issue', value: '', ttl: 14400, customTtl: false };

function fromRecord(r: DnsRecord, defaultTtl: number): Values {
  const d = r.data ?? {};
  return {
    ...EMPTY,
    type: r.type,
    name: r.name,
    content: r.type === 'TXT' || r.type === 'A' || r.type === 'AAAA' ? (d.content ?? r.content) : '',
    target: d.target ?? '',
    priority: d.priority ?? r.priority ?? 10,
    weight: d.weight ?? 5,
    port: d.port ?? 5060,
    flags: d.flags ?? 0,
    tag: d.tag ?? 'issue',
    value: d.value ?? '',
    ttl: r.ttl || defaultTtl,
  };
}

/** Turn what the user typed into a relative name ("blog.contoh.com" in zone contoh.com -> "blog"). */
function relName(raw: string, zoneName: string): string {
  const n = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!n || n === zoneName) return '@';
  return n.endsWith(`.${zoneName}`) ? n.slice(0, -(zoneName.length + 1)) : n;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^(?=.*:)[0-9a-f:.]{2,45}$/i;
const LABELS = /^(\*|(\*\.)?[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)*)$/;
const HOST = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)*\.?$/i;
const intIn = (x: unknown, lo: number, hi: number) => String(x).trim() !== '' && Number.isInteger(Number(x)) && Number(x) >= lo && Number(x) <= hi;

/** Client-side checks so obvious mistakes show under the field (the server re-validates everything). */
function validate(v: Values, zoneName: string): Partial<Record<keyof Values, string>> {
  const e: Partial<Record<keyof Values, string>> = {};
  const req = t('Wajib diisi', 'Required');
  const name = relName(v.name, zoneName);
  if (name !== '@' && !LABELS.test(name)) e.name = t('Hanya huruf, angka, tanda minus, garis bawah dan titik. Contoh: blog atau _dmarc', 'Letters, digits, hyphens, underscores and dots only. Example: blog or _dmarc');
  if (v.type === 'SRV' && !name.startsWith('_')) e.name = t('Nama SRV harus berbentuk _layanan._protokol, mis. _sip._tcp', 'An SRV name must look like _service._proto, e.g. _sip._tcp');
  const content = v.content.trim();
  const target = v.target.trim();
  if (v.type === 'A') e.content = !content ? req : IPV4.test(content) ? undefined : t('Bukan alamat IPv4 yang valid, contoh: 103.150.10.20', 'Not a valid IPv4 address, e.g. 103.150.10.20');
  if (v.type === 'AAAA') e.content = !content ? req : IPV6.test(content) ? undefined : t('Bukan alamat IPv6 yang valid, contoh: 2001:db8::10', 'Not a valid IPv6 address, e.g. 2001:db8::10');
  if (v.type === 'TXT' && !content) e.content = req;
  if (['CNAME', 'NS', 'MX', 'SRV'].includes(v.type)) e.target = !target ? req : HOST.test(target) ? undefined : t('Isi nama host, contoh: mail.contoh.com', 'Enter a hostname, e.g. mail.contoh.com');
  if ((v.type === 'MX' || v.type === 'SRV') && !intIn(v.priority, 0, 65535)) e.priority = t('Angka 0–65535', 'A number 0–65535');
  if (v.type === 'SRV' && !intIn(v.weight, 0, 65535)) e.weight = t('Angka 0–65535', 'A number 0–65535');
  if (v.type === 'SRV' && !intIn(v.port, 0, 65535)) e.port = t('Angka 0–65535', 'A number 0–65535');
  if (v.type === 'CAA' && !intIn(v.flags, 0, 255)) e.flags = t('Angka 0–255', 'A number 0–255');
  if (v.type === 'CAA' && !v.value.trim()) e.value = req;
  if (!intIn(v.ttl, 60, 604800)) e.ttl = t('TTL harus 60–604800 detik', 'TTL must be 60–604800 seconds');
  return e;
}

/** Build the API body for the chosen type. */
function toBody(v: Values, zoneName: string) {
  const body: Record<string, unknown> = { name: relName(v.name, zoneName), type: v.type, ttl: Number(v.ttl) };
  switch (v.type) {
    case 'A':
    case 'AAAA':
    case 'TXT':
      body.content = v.content.trim();
      break;
    case 'CNAME':
    case 'NS':
      body.target = v.target.trim();
      break;
    case 'MX':
      body.priority = Number(v.priority);
      body.target = v.target.trim();
      break;
    case 'SRV':
      body.priority = Number(v.priority);
      body.weight = Number(v.weight);
      body.port = Number(v.port);
      body.target = v.target.trim();
      break;
    case 'CAA':
      body.flags = Number(v.flags);
      body.tag = v.tag;
      body.value = v.value.trim();
      break;
  }
  return body;
}

/** Add / edit one DNS record with the right fields for its type. */
export default function RecordDialog({
  open,
  onOpenChange,
  zone,
  base,
  meta,
  record,
  initialType,
  staff: _staff,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  zone: DnsZone;
  base: string;
  meta?: DnsMeta;
  record?: DnsRecord | null;
  initialType?: string;
  staff: boolean;
}) {
  const defaultTtl = meta?.default_ttl ?? 14400;
  const editing = !!record;
  const form = useForm<Values>(EMPTY, { validate: (x) => validate(x, zone.name) });
  const v = form.values;
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setServerError(null);
    form.reset(record ? fromRecord(record, defaultTtl) : { ...EMPTY, type: initialType ?? 'A', ttl: defaultTtl });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, record?.id, initialType]);

  const zoneBase = `${base}/zones/${zone.id}`;
  const save = useApiMutation<Record<string, unknown>, DnsRecord>({
    method: editing ? 'PUT' : 'POST',
    url: editing ? `${zoneBase}/records/${record!.id}` : `${zoneBase}/records`,
    invalidate: [`${zoneBase}/records`, `${base}/zones`, `${zoneBase}/health`],
    errorToast: false,
    success: editing ? { id: 'Berhasil menyimpan record', en: 'Record saved' } : { id: 'Berhasil menambah record', en: 'Record added' },
  });

  const ttlOptions = useMemo(() => {
    const list = [...(meta?.ttl_options ?? [300, 3600, 14400, 86400])];
    if (!list.includes(v.ttl)) list.push(v.ttl);
    return list.sort((a, b) => a - b).map((n) => ({ value: String(n), label: ttlLabel(n) }));
  }, [meta, v.ttl]);

  const typeOpts = RECORD_TYPES.map((ty) => ({ value: ty, label: typeLabel(ty) }));
  const info = TYPE_INFO[v.type];
  const metaType = meta?.types.find((m) => m.type === v.type);
  const apex = v.name.trim() === '' || v.name.trim() === '@';

  const nameHint =
    v.type === 'SRV'
      ? t('Contoh: _sip._tcp', 'Example: _sip._tcp')
      : v.type === 'CNAME' || v.type === 'A' || v.type === 'AAAA'
        ? t('Isi @ untuk domain utama, atau nama subdomain seperti “blog”. “*” untuk semua subdomain.', 'Use @ for the main domain, or a subdomain like “blog”. “*” matches every subdomain.')
        : t('Isi @ untuk domain utama, atau nama subdomain.', 'Use @ for the main domain, or a subdomain name.');

  const err = form.errors as Record<string, any>;

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={Globe}
      size="lg"
      title={editing ? t('Ubah record', 'Edit record') : t('Tambah record', 'Add record')}
      description={zone.name}
      submitLabel={editing ? t('Simpan', 'Save') : t('Tambah record', 'Add record')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (vals) => {
        setServerError(null);
        try {
          await save.mutateAsync(toBody(vals, zone.name));
        } catch (e) {
          // Field errors go under the inputs; anything else stays visible inside the dialog (not a toast behind it).
          if (!form.applyApiError(e)) setServerError(errorMessage(e));
          return;
        }
        onOpenChange(false);
      })}
    >
      <div className="grid gap-4">
        {serverError && (
          <Alert tone="danger" title={editing ? t('Record belum tersimpan', 'Record not saved') : t('Record belum ditambahkan', 'Record not added')}>
            {serverError}
          </Alert>
        )}
        {record && !record.editable && (
          <Alert tone="warning" title={t('Record ini dikelola sistem', 'This record is managed by the system')}>
            {t('Mengubahnya bisa membuat email atau website berhenti bekerja. Pastikan Anda tahu apa yang diubah.', 'Changing it can break email or the website. Make sure you know what you are changing.')}
          </Alert>
        )}
        <FormField label={t('Jenis record', 'Record type')} hint={info ? t(info.hintId, info.hintEn) : undefined} error={err.type}>
          {editing ? (
            <Input value={typeLabel(v.type)} disabled readOnly />
          ) : (
            <Select value={v.type} onChange={(e) => form.setValue('type', e.target.value)} options={typeOpts} />
          )}
        </FormField>

        <FormField label={t('Nama', 'Name')} hint={metaType?.name_hint ? undefined : nameHint} error={err.name}>
          <Input
            mono
            placeholder="@"
            suffix={`.${zone.name}`}
            value={v.name}
            onChange={(e) => form.setValue('name', e.target.value.toLowerCase())}
            autoFocus
          />
        </FormField>
        {metaType?.name_hint && <p className="-mt-2 text-xs text-fg-muted">{t('Format nama:', 'Name format:')} <code className="font-mono">{metaType.name_hint}</code></p>}

        {(v.type === 'A' || v.type === 'AAAA') && (
          <FormField
            label={v.type === 'A' ? t('Alamat IPv4', 'IPv4 address') : t('Alamat IPv6', 'IPv6 address')}
            hint={v.type === 'A' && meta?.server_ip ? t(`IP server ini: ${meta.server_ip}`, `This server's IP: ${meta.server_ip}`) : undefined}
            error={err.content}
            required
          >
            <Input mono placeholder={v.type === 'A' ? '103.150.10.20' : '2001:db8::10'} {...form.bind('content')} />
          </FormField>
        )}
        {(v.type === 'CNAME' || v.type === 'NS') && (
          <FormField
            label={v.type === 'CNAME' ? t('Mengarah ke', 'Points to') : t('Nameserver', 'Nameserver')}
            hint={v.type === 'CNAME' ? t('Nama domain tujuan, mis. toko.shopify.com. Tidak boleh sama dengan record lain di nama ini.', 'Target hostname, e.g. shop.shopify.com. Cannot share a name with other records.') : metaType?.note || t('Hanya untuk subdomain; NS di domain utama dikelola sistem.', 'Subdomains only; NS at the main domain is managed by the system.')}
            error={err.target ?? err.content}
            required
          >
            <Input mono placeholder={v.type === 'CNAME' ? 'toko.contoh.com' : 'ns1.contoh.com'} {...form.bind('target')} />
          </FormField>
        )}
        {v.type === 'MX' && (
          <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
            <FormField label={t('Prioritas', 'Priority')} hint={t('Kecil = utama', 'Lower = preferred')} error={err.priority} required>
              <Input type="number" min={0} max={65535} {...form.bind('priority')} />
            </FormField>
            <FormField label={t('Server email', 'Mail server')} error={err.target ?? err.content} required>
              <Input mono placeholder="mail.contoh.com" {...form.bind('target')} />
            </FormField>
          </div>
        )}
        {v.type === 'TXT' && (
          <FormField
            label={t('Isi teks', 'Text value')}
            hint={t('Tanpa tanda kutip. Teks panjang dipecah otomatis.', 'No quotes needed. Long values are split automatically.')}
            error={err.content}
            required
          >
            <Textarea mono rows={3} placeholder="v=spf1 a mx ~all" {...form.bind('content')} />
          </FormField>
        )}
        {v.type === 'SRV' && (
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label={t('Prioritas', 'Priority')} error={err.priority} required>
              <Input type="number" min={0} {...form.bind('priority')} />
            </FormField>
            <FormField label={t('Bobot', 'Weight')} error={err.weight} required>
              <Input type="number" min={0} {...form.bind('weight')} />
            </FormField>
            <FormField label="Port" error={err.port} required>
              <Input type="number" min={0} max={65535} {...form.bind('port')} />
            </FormField>
            <div className="sm:col-span-3">
              <FormField label={t('Target', 'Target')} error={err.target ?? err.content} required>
                <Input mono placeholder="sip.contoh.com" {...form.bind('target')} />
              </FormField>
            </div>
          </div>
        )}
        {v.type === 'CAA' && (
          <div className="grid gap-4 sm:grid-cols-[6rem_10rem_1fr]">
            <FormField label="Flag" error={err.flags} hint="0">
              <Input type="number" min={0} max={255} {...form.bind('flags')} />
            </FormField>
            <FormField label="Tag" error={err.tag}>
              <Select
                value={v.tag}
                onChange={(e) => form.setValue('tag', e.target.value)}
                options={[
                  { value: 'issue', label: t('issue (sertifikat biasa)', 'issue (normal certs)') },
                  { value: 'issuewild', label: t('issuewild (wildcard)', 'issuewild (wildcard)') },
                  { value: 'iodef', label: t('iodef (lapor pelanggaran)', 'iodef (report violations)') },
                ]}
              />
            </FormField>
            <FormField label={t('Nilai', 'Value')} error={err.value ?? err.content} required>
              <Input mono placeholder="letsencrypt.org" {...form.bind('value')} />
            </FormField>
          </div>
        )}

        <FormField label="TTL" hint={t('Berapa lama perubahan di-cache. Pilih pendek (5 menit) jika Anda akan sering mengubah.', 'How long resolvers cache this record. Pick short (5 min) if you will change it often.')} error={err.ttl}>
          {v.customTtl ? (
            <Input type="number" min={60} max={604800} suffix={t('detik', 'seconds')} value={v.ttl} onChange={(e) => form.setValue('ttl', Number(e.target.value))} />
          ) : (
            <RadioGroup
              variant="list"
              orientation="horizontal"
              value={String(v.ttl)}
              onValueChange={(x) => (x === 'custom' ? form.setValue('customTtl', true) : form.setValue('ttl', Number(x)))}
              options={[...ttlOptions, { value: 'custom', label: t('Lainnya…', 'Custom…') }]}
            />
          )}
        </FormField>
        {apex && v.type === 'CNAME' && (
          <Alert tone="warning">{t('CNAME tidak boleh berada di domain utama (@) karena bentrok dengan record NS/MX. Gunakan subdomain atau record A.', 'A CNAME cannot sit at the main domain (@); it clashes with NS/MX. Use a subdomain or an A record.')}</Alert>
        )}
      </div>
    </FormDialog>
  );
}
