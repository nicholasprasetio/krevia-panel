import {
  Archive,
  Boxes,
  Cpu,
  Database,
  Download,
  FolderOpen,
  Globe,
  HardDrive,
  Inbox,
  Mail,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Settings,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  ActionMenu,
  Alert,
  AreaChart,
  Avatar,
  Badge,
  BarChart,
  BrandLogo,
  BrandMark,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  CodeBlock,
  CodeEditor,
  confirm,
  CopyButton,
  DataTable,
  Dialog,
  DonutChart,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  FileDropzone,
  FormDialog,
  FormField,
  IconButton,
  InfoTip,
  Input,
  KeyValueList,
  Kbd,
  PageHeader,
  Pagination,
  PasswordInput,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  RadioGroup,
  SaveBar,
  SearchInput,
  Section,
  SectionStack,
  Select,
  Sheet,
  SimModeBadge,
  Skeleton,
  Spinner,
  StatCard,
  StatusBadge,
  Steps,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Terminal,
  Textarea,
  Toolbar,
  ToolbarSpacer,
  Tooltip,
  UsageMeter,
  type Column,
} from '@/components/ui';
import { formatDateTime, formatIDR, formatMB, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useForm } from '@/lib/useForm';
import { sleep } from '@/lib/utils';

/* ------------------------------------------------------------------ */
/* Sample data (shown only in this reviewer gallery)                    */
/* ------------------------------------------------------------------ */

interface DemoRow {
  id: number;
  username: string;
  domain: string;
  package: string;
  status: string;
  disk_mb: number;
  created_at: string;
}

const STATUSES = ['active', 'active', 'suspended', 'pending', 'active', 'error', 'active'];
const PACKAGES = ['Starter', 'Bisnis', 'Pro', 'Enterprise'];
const DOMAINS = ['tokobatik', 'kopinusantara', 'sekolahku', 'klinikputri', 'bengkelmaju', 'rumahmakan', 'travelbali', 'studiofoto', 'jasahukum', 'tokobuku', 'gymsehat', 'katering'];
const ROWS: DemoRow[] = DOMAINS.map((d, i) => ({
  id: i + 1,
  username: d.slice(0, 8),
  domain: `${d}.id`,
  package: PACKAGES[i % PACKAGES.length],
  status: STATUSES[i % STATUSES.length],
  disk_mb: Math.round(((i * 7919) % 9000) + 120),
  created_at: new Date(Date.now() - i * 86400000 * 9).toISOString(),
}));

const TRAFFIC = Array.from({ length: 14 }, (_, i) => ({
  day: `${i + 1} Des`,
  web: Math.round(1800 + Math.sin(i / 2) * 600 + i * 40),
  email: Math.round(500 + Math.cos(i / 3) * 200 + i * 10),
}));

const SAMPLE_CODE = `<?php
// wp-config.php (contoh)
define('DB_NAME', 'toko_wp');
define('DB_USER', 'toko_wp');
define('WP_DEBUG', false);
`;

/* ------------------------------------------------------------------ */

function Demo({ title, id, children, description }: { title: string; id: string; description?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24">
      <h2 className="text-lg font-semibold tracking-tight text-fg">{title}</h2>
      {description && <p className="mt-1 text-sm text-fg-muted">{description}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={'flex flex-wrap items-center gap-3 ' + (className ?? '')}>{children}</div>;
}

const NAV = [
  ['buttons', 'Button'],
  ['forms', 'Form'],
  ['feedback', 'Feedback'],
  ['data', 'Data'],
  ['table', 'DataTable'],
  ['overlays', 'Overlay'],
  ['layout', 'Layout'],
  ['charts', 'Charts'],
  ['code', 'Code'],
  ['upload', 'Upload'],
];

export default function UiKit() {
  const [dialog, setDialog] = useState(false);
  const [formDialog, setFormDialog] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [sw, setSw] = useState(true);
  const [chk, setChk] = useState(false);
  const [radio, setRadio] = useState('starter');
  const [plan, setPlan] = useState('pro');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(3);
  const [perPage, setPerPage] = useState(20);
  const [step, setStep] = useState(1);
  const [code, setCode] = useState(SAMPLE_CODE);
  const [terminalOn, setTerminalOn] = useState(false);
  const [loadingBtn, setLoadingBtn] = useState(false);
  const form = useForm({ email: '', quota: '1024', password: '' });
  const settings = useForm({ siteName: 'Krevia Hosting', backups: true });

  const columns: Column<DemoRow>[] = [
    { key: 'domain', header: t('Domain', 'Domain'), sortable: true, primary: true, render: (r) => <span className="font-medium text-fg">{r.domain}</span> },
    { key: 'username', header: t('Pengguna', 'Username'), sortable: true, mono: true },
    { key: 'package', header: t('Paket', 'Package'), hideBelowLg: true },
    { key: 'disk_mb', header: t('Disk', 'Disk'), sortable: true, align: 'right', render: (r) => formatMB(r.disk_mb) },
    { key: 'status', header: t('Status', 'Status'), render: (r) => <StatusBadge status={r.status} /> },
    { key: 'created_at', header: t('Dibuat', 'Created'), sortable: true, hideOnMobile: true, hideBelowLg: true, render: (r) => formatRelative(r.created_at) },
  ];

  return (
    <div className="grid gap-8">
      <PageHeader
        icon={Boxes}
        title={t('Galeri Komponen UI', 'UI Component Gallery')}
        description={t('Semua komponen dasar Krevia Panel di satu halaman — referensi untuk penulis modul dan reviewer. Lihat docs/WEB_GUIDE.md.', 'Every Krevia Panel building block on one page — a reference for module authors and reviewers. See docs/WEB_GUIDE.md.')}
        badge={<Badge tone="info">super admin</Badge>}
        actions={<SimModeBadge />}
      />

      <nav aria-label="UI kit" className="flex flex-wrap gap-2">
        {NAV.map(([id, label]) => (
          <a key={id} href={`#${id}`} className="rounded-full border border-line bg-surface px-3 py-1 text-sm text-fg-muted hover:border-primary hover:text-primary-text focus-visible:outline-2 focus-visible:outline-primary">
            {label}
          </a>
        ))}
      </nav>

      {/* Buttons */}
      <Demo id="buttons" title="Button · IconButton · Badge · Kbd · Avatar · BrandLogo">
        <Card>
          <CardContent className="grid gap-5">
            <Row>
              <Button icon={Plus}>{t('Buat akun', 'Create account')}</Button>
              <Button variant="secondary">{t('Sekunder', 'Secondary')}</Button>
              <Button variant="outline" icon={Download}>{t('Unduh', 'Download')}</Button>
              <Button variant="ghost">{t('Ghost', 'Ghost')}</Button>
              <Button variant="danger" icon={Trash2}>{t('Hapus', 'Delete')}</Button>
              <Button variant="danger-outline">{t('Tangguhkan', 'Suspend')}</Button>
              <Button variant="link">{t('Tautan', 'Link')}</Button>
            </Row>
            <Row>
              <Button size="xs">XS</Button>
              <Button size="sm">SM</Button>
              <Button size="md">MD</Button>
              <Button size="lg">LG</Button>
              <Button
                loading={loadingBtn}
                icon={RefreshCw}
                onClick={async () => {
                  setLoadingBtn(true);
                  await sleep(1500);
                  setLoadingBtn(false);
                  toast.success(t('Berhasil disinkronkan', 'Synced successfully'));
                }}
              >
                {t('Sinkronkan', 'Sync')}
              </Button>
              <Button disabled>{t('Nonaktif', 'Disabled')}</Button>
              <IconButton icon={Pencil} label={t('Ubah', 'Edit')} variant="ghost" />
              <IconButton icon={Settings} label={t('Pengaturan', 'Settings')} variant="outline" />
              <IconButton icon={Trash2} label={t('Hapus', 'Delete')} variant="danger" />
            </Row>
            <Row>
              <Badge>neutral</Badge>
              <Badge tone="primary">primary</Badge>
              <Badge tone="success" dot>success</Badge>
              <Badge tone="warning" dot pulse>warning</Badge>
              <Badge tone="danger" outline>danger</Badge>
              <Badge tone="info" icon={ShieldCheck} size="md">info</Badge>
              {['active', 'suspended', 'pending', 'running', 'failed', 'disabled', 'expired'].map((s) => (
                <StatusBadge key={s} status={s} />
              ))}
            </Row>
            <Row>
              <Avatar name="Rina Wulandari" size="xs" />
              <Avatar name="Dewi Puspitasari" size="sm" />
              <Avatar name="Budi Santoso" />
              <Avatar name="Sari" size="lg" />
              <span className="text-sm text-fg-muted">
                <Kbd>Ctrl</Kbd> + <Kbd>K</Kbd>
              </span>
              <BrandMark size={28} />
              <BrandLogo subtitle="WHM" />
              <div className="rounded-lg bg-nav px-3 py-2">
                <BrandLogo tone="light" subtitle="Hosting" size={28} />
              </div>
            </Row>
          </CardContent>
        </Card>
      </Demo>

      {/* Forms */}
      <Demo id="forms" title="Input · Select · Checkbox · Switch · RadioGroup · PasswordInput · SearchInput · FormField">
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardContent className="grid gap-4">
              {/* Side by side: the hint on the left must not stretch / re-centre the input on the right. */}
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={t('Nama pengguna', 'Username')} hint={t('Huruf kecil dan angka, 3–16 karakter.', 'Lowercase letters and digits, 3–16 characters.')}>
                  <Input placeholder="tokobatik" />
                </FormField>
                <FormField label="Port">
                  <Input type="number" defaultValue={3306} />
                </FormField>
              </div>
              {/* Fragment / composite child: nothing is cloned, so point the label at the control with htmlFor. */}
              <FormField label={t('Rentang port', 'Port range')} htmlFor="kit-port-from">
                <>
                  <div className="flex items-center gap-2">
                    <Input id="kit-port-from" type="number" defaultValue={49152} aria-label={t('Port awal', 'First port')} />
                    <span className="text-fg-subtle">–</span>
                    <Input type="number" defaultValue={65534} aria-label={t('Port akhir', 'Last port')} />
                  </div>
                </>
              </FormField>
              <FormField label={t('Alamat email', 'Email address')} hint={t('Akan menjadi login webmail.', 'Will be the webmail login.')} required>
                <Input icon={Mail} suffix="@tokobatik.id" placeholder="info" />
              </FormField>
              <FormField label={t('Situs', 'Site')} error={t('Domain tidak valid', 'Invalid domain')}>
                <Input prefix="https://" defaultValue="toko batik" />
              </FormField>
              <FormField label={t('Kuota', 'Quota')} optional>
                <Input type="number" suffix="MB" defaultValue={1024} />
              </FormField>
              <FormField label={t('Versi PHP', 'PHP version')}>
                <Select options={['8.1', '8.2', '8.3', '8.4'].map((v) => ({ value: v, label: `PHP ${v}` }))} defaultValue="8.3" />
              </FormField>
              <FormField label={t('Catatan', 'Notes')}>
                <Textarea placeholder={t('Catatan internal untuk tim support…', 'Internal notes for the support team…')} />
              </FormField>
              <FormField label={t('Kata sandi', 'Password')} labelAside={<InfoTip content={t('Minimal 10 karakter.', 'At least 10 characters.')} />}>
                <PasswordInput generate showStrength />
              </FormField>
              <SearchInput value={search} onValueChange={setSearch} placeholder={t('Cari akun…', 'Search accounts…')} slashFocus />
            </CardContent>
          </Card>
          <Card>
            <CardContent className="grid gap-5">
              <Checkbox checked={chk} onCheckedChange={setChk} label={t('Kirim email selamat datang', 'Send welcome email')} description={t('Berisi detail login dan nameserver.', 'Contains login details and nameservers.')} />
              <Checkbox checked="indeterminate" label={t('Sebagian dipilih', 'Partially selected')} />
              <Switch checked={sw} onCheckedChange={setSw} label={t('Akses SSH', 'SSH access')} description={t('Izinkan pemilik akun login lewat terminal.', 'Allow the account owner to log in via terminal.')} />
              <Switch checked={!sw} onCheckedChange={(v) => setSw(!v)} size="sm" labelLeft label={t('Mode ringkas', 'Compact mode')} />
              <RadioGroup
                value={radio}
                onValueChange={setRadio}
                aria-label={t('Paket', 'Package')}
                options={[
                  { value: 'starter', label: 'Starter', description: t('1 domain, 5 GB', '1 domain, 5 GB') },
                  { value: 'bisnis', label: 'Bisnis', description: t('5 domain, 20 GB', '5 domains, 20 GB') },
                ]}
              />
              <RadioGroup
                variant="cards"
                columns={3}
                value={plan}
                onValueChange={setPlan}
                aria-label={t('Paket', 'Plan')}
                options={[
                  { value: 'basic', label: 'Basic', description: formatIDR(15000) + t('/bln', '/mo'), icon: HardDrive },
                  { value: 'pro', label: 'Pro', description: formatIDR(45000) + t('/bln', '/mo'), icon: Cpu },
                  { value: 'max', label: 'Max', description: formatIDR(99000) + t('/bln', '/mo'), icon: Server },
                ]}
              />
            </CardContent>
          </Card>
        </div>
      </Demo>

      {/* Feedback */}
      <Demo id="feedback" title="Alert · Spinner · Skeleton · Progress · EmptyState · toast">
        <div className="grid gap-4">
          <Alert tone="info" title={t('Info', 'Info')}>{t('Perubahan DNS butuh waktu hingga 24 jam untuk menyebar.', 'DNS changes can take up to 24 hours to propagate.')}</Alert>
          <Alert tone="success" title={t('Berhasil', 'Success')}>{t('Sertifikat SSL aktif untuk tokobatik.id.', 'SSL certificate is active for tokobatik.id.')}</Alert>
          <Alert tone="warning" title={t('Kuota hampir penuh', 'Quota almost full')} action={<Button size="sm" variant="outline">{t('Upgrade', 'Upgrade')}</Button>}>
            {t('Disk terpakai 92%. Email baru bisa ditolak jika penuh.', 'Disk is 92% used. New email may be rejected when full.')}
          </Alert>
          <Alert tone="danger" title={t('Akun ditangguhkan', 'Account suspended')} onDismiss={() => toast(t('Ditutup', 'Dismissed'))}>
            {t('Situs menampilkan halaman penangguhan sampai akun diaktifkan kembali.', 'Sites show a suspension page until the account is reactivated.')}
          </Alert>
          <Card>
            <CardContent className="grid gap-4">
              <Row>
                <Spinner size="sm" />
                <Spinner />
                <Spinner size="lg" label={t('Memuat…', 'Loading…')} />
                <Button variant="outline" size="sm" onClick={() => toast.success(t('Berhasil menyimpan', 'Saved successfully'))}>toast.success</Button>
                <Button variant="outline" size="sm" onClick={() => toast.error(t('Gagal menghubungi server', 'Could not reach the server'))}>toast.error</Button>
                <Button variant="outline" size="sm" onClick={() => toast.info(t('Backup dijadwalkan', 'Backup scheduled'))}>toast.info</Button>
              </Row>
              <div className="grid gap-2">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-24 w-full" />
              </div>
              <div className="grid gap-3">
                <Progress value={35} />
                <Progress value={78} tone="auto" />
                <Progress value={95} tone="auto" size="md" />
                <Progress indeterminate size="xs" />
              </div>
            </CardContent>
          </Card>
          <Card>
            <EmptyState
              icon={Inbox}
              title={t('Belum ada akun email', 'No email accounts yet')}
              description={t('Buat alamat profesional seperti info@domainanda.id agar pelanggan lebih percaya.', 'Create a professional address like info@yourdomain.id so customers trust you more.')}
              action={<Button icon={Plus}>{t('Buat akun email', 'Create email account')}</Button>}
              secondary={<Button variant="link" size="sm">{t('Pelajari dulu', 'Learn first')}</Button>}
            />
          </Card>
        </div>
      </Demo>

      {/* Data display */}
      <Demo id="data" title="StatCard · UsageMeter · KeyValueList · Card · Tabs · Steps · Pagination">
        <div className="grid gap-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label={t('Akun hosting', 'Hosting accounts')} value="128" icon={Users} trend={{ value: 12.5, label: t('bulan ini', 'this month') }} />
            <StatCard label={t('Domain', 'Domains')} value="342" icon={Globe} tone="info" hint={t('17 akan kedaluwarsa', '17 expiring soon')} />
            <StatCard label={t('Beban CPU', 'CPU load')} value="38%" icon={Cpu} tone="warning" trend={{ value: 4, invert: true }} />
            <StatCard label={t('Memuat', 'Loading')} value="" loading />
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title={t('Statistik', 'Statistics')} icon={HardDrive} description={t('Warna: <70% hijau, <90% kuning, selebihnya merah.', 'Colours: <70% green, <90% amber, else red.')} />
              <CardContent className="grid gap-4">
                <UsageMeter label={t('Ruang disk', 'Disk space')} icon={HardDrive} value={2300} limit={10240} unit="mb" />
                <UsageMeter label={t('Bandwidth', 'Bandwidth')} value={81000} limit={102400} unit="mb" />
                <UsageMeter label={t('Akun email', 'Email accounts')} icon={Mail} value={47} limit={50} />
                <UsageMeter label={t('Database', 'Databases')} icon={Database} value={3} limit={0} />
                <UsageMeter label={t('Ringkas', 'Compact')} value={12} limit={20} compact />
              </CardContent>
            </Card>
            <Card>
              <CardHeader title={t('Info akun', 'Account info')} actions={<CopyButton value="203.0.113.10" label={t('Salin IP', 'Copy IP')} />} />
              <CardContent>
                <KeyValueList
                  items={[
                    { label: t('Alamat IP', 'IP address'), value: '203.0.113.10', mono: true, copy: '203.0.113.10' },
                    { label: t('Direktori home', 'Home directory'), value: '/home/tokobatik', mono: true },
                    { label: 'PHP', value: '8.3' },
                    { label: t('Paket', 'Package'), value: <Badge tone="primary">Bisnis</Badge> },
                    { label: t('Dibuat', 'Created'), value: formatDateTime(new Date()), hint: t('Waktu Jakarta', 'Jakarta time') },
                  ]}
                />
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardHeader>
              <CardTitle>{t('Card dengan komposisi manual', 'Card with manual composition')}</CardTitle>
              <CardDescription>CardHeader · CardTitle · CardDescription · CardContent · CardFooter</CardDescription>
            </CardHeader>
            <CardContent>
              <Tabs defaultValue="overview">
                <TabsList>
                  <TabsTrigger value="overview" icon={Globe}>{t('Ringkasan', 'Overview')}</TabsTrigger>
                  <TabsTrigger value="dns" count={12}>DNS</TabsTrigger>
                  <TabsTrigger value="ssl" icon={ShieldCheck}>SSL</TabsTrigger>
                </TabsList>
                <TabsContent value="overview" className="pt-4 text-sm text-fg-muted">{t('Konten tab ringkasan.', 'Overview tab content.')}</TabsContent>
                <TabsContent value="dns" className="pt-4 text-sm text-fg-muted">{t('12 record DNS.', '12 DNS records.')}</TabsContent>
                <TabsContent value="ssl" className="pt-4 text-sm text-fg-muted">{t('Sertifikat aktif.', 'Certificate active.')}</TabsContent>
              </Tabs>
              <Tabs defaultValue="a" className="mt-6">
                <TabsList variant="pills">
                  <TabsTrigger value="a">{t('Harian', 'Daily')}</TabsTrigger>
                  <TabsTrigger value="b">{t('Mingguan', 'Weekly')}</TabsTrigger>
                  <TabsTrigger value="c">{t('Bulanan', 'Monthly')}</TabsTrigger>
                </TabsList>
              </Tabs>
              <div className="mt-8">
                <Steps
                  current={step}
                  onStepClick={setStep}
                  steps={[
                    { title: t('Domain', 'Domain'), description: t('Pilih domain', 'Pick a domain') },
                    { title: t('Paket', 'Package') },
                    { title: t('Pemilik', 'Owner') },
                    { title: t('Tinjau', 'Review') },
                  ]}
                />
                <Row className="mt-4">
                  <Button size="sm" variant="outline" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>{t('Kembali', 'Back')}</Button>
                  <Button size="sm" disabled={step === 3} onClick={() => setStep((s) => s + 1)}>{t('Lanjut', 'Next')}</Button>
                </Row>
              </div>
            </CardContent>
            <CardFooter>
              <Pagination page={page} perPage={perPage} total={412} onPageChange={setPage} onPerPageChange={setPerPage} />
            </CardFooter>
          </Card>
        </div>
      </Demo>

      {/* DataTable */}
      <Demo id="table" title="DataTable" description={t('Klien-side: cari, urutkan, pilih banyak, menu aksi per baris. Di ponsel berubah menjadi kartu.', 'Client-side: search, sort, bulk select, per-row action menu. Becomes cards on mobile.')}>
        <DataTable<DemoRow>
          rows={ROWS}
          columns={columns}
          searchable
          selectable
          pageSize={5}
          bulkActions={[
            { label: t('Tangguhkan', 'Suspend'), icon: Archive, onSelect: (rows, clear) => { toast.success(t(`${rows.length} akun ditangguhkan`, `${rows.length} accounts suspended`)); clear(); } },
            { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, onSelect: async (rows, clear) => { if (await confirm({ title: t(`Hapus ${rows.length} akun?`, `Delete ${rows.length} accounts?`), danger: true })) clear(); } },
          ]}
          rowActions={(r) => [
            { label: t('Buka cPanel', 'Open cPanel'), icon: FolderOpen, onSelect: () => toast(r.domain) },
            { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => toast(r.username) },
            { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => void confirm({ title: t(`Hapus ${r.domain}?`, `Delete ${r.domain}?`), danger: true, typeToConfirm: r.username }) },
          ]}
          toolbar={<Select selectSize="sm" placeholder={t('Semua status', 'All statuses')} options={[{ value: 'active', label: t('Aktif', 'Active') }, { value: 'suspended', label: t('Ditangguhkan', 'Suspended') }]} aria-label="Status" />}
        />
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <DataTable<DemoRow> rows={[]} columns={columns.slice(0, 3)} empty={{ icon: Globe, title: t('Belum ada domain', 'No domains yet'), description: t('Tambahkan domain pertama Anda.', 'Add your first domain.') }} />
          <DataTable<DemoRow> rows={[]} loading columns={columns.slice(0, 3)} />
        </div>
      </Demo>

      {/* Overlays */}
      <Demo id="overlays" title="Dialog · FormDialog · confirm() · Sheet · DropdownMenu · ActionMenu · Tooltip · Popover">
        <Card>
          <CardContent>
            <Row>
              <Button variant="outline" onClick={() => setDialog(true)}>Dialog</Button>
              <Button variant="outline" onClick={() => setFormDialog(true)}>FormDialog</Button>
              <Button
                variant="outline"
                onClick={async () => {
                  const ok = await confirm({ title: t('Mulai ulang layanan web?', 'Restart the web service?'), description: t('Situs tidak bisa diakses selama ±5 detik.', 'Sites are unavailable for about 5 seconds.'), confirmLabel: t('Mulai ulang', 'Restart'), onConfirm: () => sleep(1200) });
                  if (ok) toast.success(t('Berhasil memulai ulang', 'Restarted successfully'));
                }}
              >
                confirm()
              </Button>
              <Button
                variant="danger-outline"
                onClick={() => void confirm({ title: t('Hapus akun tokobatik?', 'Delete account tokobatik?'), description: t('Semua file, email dan database akan dihapus permanen. Tindakan ini tidak bisa dibatalkan.', 'All files, email and databases will be permanently deleted. This cannot be undone.'), danger: true, typeToConfirm: 'tokobatik', confirmLabel: t('Hapus permanen', 'Delete permanently') })}
              >
                confirm({'{'} typeToConfirm {'}'})
              </Button>
              <Button variant="outline" onClick={() => setSheet(true)}>Sheet</Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline">DropdownMenu</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuLabel>{t('Akun', 'Account')}</DropdownMenuLabel>
                  <DropdownMenuItem icon={Pencil} shortcut="E">{t('Ubah', 'Edit')}</DropdownMenuItem>
                  <DropdownMenuItem icon={Download}>{t('Unduh backup', 'Download backup')}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem icon={Trash2} danger>{t('Hapus', 'Delete')}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <ActionMenu items={[{ label: t('Ubah', 'Edit'), icon: Pencil }, { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true }]} />
              <Tooltip content={t('Tooltip yang membantu', 'A helpful tooltip')}>
                <Button variant="ghost">Tooltip</Button>
              </Tooltip>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="ghost">Popover</Button>
                </PopoverTrigger>
                <PopoverContent className="w-72 text-sm text-fg-muted">
                  {t('Popover cocok untuk filter kecil atau penjelasan singkat.', 'Popovers suit small filters or short explanations.')}
                </PopoverContent>
              </Popover>
            </Row>
          </CardContent>
        </Card>
        <Dialog
          open={dialog}
          onOpenChange={setDialog}
          icon={ShieldCheck}
          title={t('Aktifkan AutoSSL', 'Enable AutoSSL')}
          description={t('Sertifikat gratis dari Let’s Encrypt akan dipasang otomatis.', 'Free Let’s Encrypt certificates will be installed automatically.')}
          footer={
            <>
              <Button variant="outline" onClick={() => setDialog(false)}>{t('Batal', 'Cancel')}</Button>
              <Button onClick={() => setDialog(false)}>{t('Aktifkan', 'Enable')}</Button>
            </>
          }
        >
          <p className="text-sm text-fg-muted">{t('Pastikan domain sudah mengarah ke server ini.', 'Make sure the domain already points to this server.')}</p>
        </Dialog>
        <FormDialog
          open={formDialog}
          onOpenChange={setFormDialog}
          icon={Mail}
          title={t('Buat akun email', 'Create email account')}
          submitting={form.submitting}
          submitLabel={t('Buat', 'Create')}
          onSubmit={form.handleSubmit(async () => {
            await sleep(800);
            toast.success(t('Berhasil membuat akun email', 'Email account created'));
            setFormDialog(false);
            form.reset();
          })}
        >
          <div className="grid gap-4">
            <FormField label={t('Alamat', 'Address')} required error={form.errors.email}>
              <Input suffix="@tokobatik.id" {...form.bind('email')} />
            </FormField>
            <FormField label={t('Kuota', 'Quota')}>
              <Input type="number" suffix="MB" {...form.bind('quota')} />
            </FormField>
            <FormField label={t('Kata sandi', 'Password')} required>
              <PasswordInput generate showStrength value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
            </FormField>
          </div>
        </FormDialog>
        <Sheet open={sheet} onOpenChange={setSheet} title={t('Detail akun', 'Account details')} description="tokobatik.id" footer={<Button onClick={() => setSheet(false)}>{t('Tutup', 'Close')}</Button>}>
          <KeyValueList items={[{ label: t('Pengguna', 'Username'), value: 'tokobatik', mono: true }, { label: t('Status', 'Status'), value: <StatusBadge status="active" /> }]} />
        </Sheet>
      </Demo>

      {/* Layout */}
      <Demo id="layout" title="Section · SaveBar · Toolbar · PageHeader">
        <div className="grid gap-6">
          <Card>
            <CardContent>
              <PageHeader
                setTitle={false}
                back={{ to: '/admin', label: t('Kembali ke daftar', 'Back to list') }}
                title="tokobatik.id"
                badge={<StatusBadge status="active" />}
                description={t('Contoh header halaman detail.', 'Example detail page header.')}
                actions={
                  <>
                    <Button variant="outline" icon={RefreshCw}>{t('Muat ulang', 'Reload')}</Button>
                    <Button icon={Pencil}>{t('Ubah', 'Edit')}</Button>
                  </>
                }
              />
            </CardContent>
          </Card>
          <Toolbar>
            <SearchInput value={search} onValueChange={setSearch} placeholder={t('Filter…', 'Filter…')} className="w-64" />
            <Select selectSize="sm" options={[{ value: 'all', label: t('Semua', 'All') }]} aria-label="Filter" />
            <ToolbarSpacer />
            <Button size="sm" icon={Plus}>{t('Tambah', 'Add')}</Button>
          </Toolbar>
          <SectionStack>
            <Section title={t('Identitas', 'Identity')} description={t('Nama yang tampil di panel dan email.', 'The name shown in the panel and emails.')}>
              <FormField label={t('Nama situs', 'Site name')}>
                <Input {...settings.bind('siteName')} />
              </FormField>
            </Section>
            <Section title={t('Backup', 'Backups')} description={t('Cadangan harian otomatis.', 'Automatic daily backups.')}>
              <Switch checked={settings.values.backups} onCheckedChange={(v) => settings.setValue('backups', v)} label={t('Aktifkan backup harian', 'Enable daily backups')} />
            </Section>
          </SectionStack>
          <SaveBar dirty={settings.dirty} saving={settings.submitting} onReset={() => settings.reset()} onSave={settings.handleSubmit(async () => { await sleep(700); toast.success(t('Berhasil menyimpan pengaturan', 'Settings saved')); settings.reset(settings.values); })} />
        </div>
      </Demo>

      {/* Charts */}
      <Demo id="charts" title="AreaChart · BarChart · DonutChart (lazy recharts)">
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader title={t('Trafik 14 hari', 'Traffic, 14 days')} />
            <CardContent>
              <AreaChart data={TRAFFIC} xKey="day" series={[{ key: 'web', label: 'Web' }, { key: 'email', label: 'Email' }]} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('Pemakaian disk', 'Disk usage')} />
            <CardContent>
              <DonutChart
                data={[{ label: 'Web', value: 5200 }, { label: 'Email', value: 2100 }, { label: 'Database', value: 900 }, { label: t('Lainnya', 'Other'), value: 400 }]}
                valueFormatter={(v) => formatMB(v)}
                centerLabel={t('Total', 'Total')}
                centerValue={formatMB(8600)}
              />
            </CardContent>
          </Card>
          <Card className="lg:col-span-3">
            <CardHeader title={t('Email per hari', 'Email per day')} />
            <CardContent>
              <BarChart data={TRAFFIC} xKey="day" series={[{ key: 'email', label: t('Terkirim', 'Sent') }, { key: 'web', label: t('Diterima', 'Received') }]} stacked height={220} />
            </CardContent>
          </Card>
        </div>
      </Demo>

      {/* Code */}
      <Demo id="code" title="CodeBlock · CopyButton · CodeEditor · Terminal (lazy)">
        <div className="grid gap-6 lg:grid-cols-2">
          <CodeBlock title="bash" code={'# Unggah via SSH\nscp -P 22 backup.tar.gz tokobatik@203.0.113.10:~/\n'} />
          <Card>
            <CardContent className="flex flex-wrap items-center gap-3">
              <code className="rounded bg-surface-2 px-2 py-1 font-mono text-sm">ns1.krevia.id</code>
              <CopyButton value="ns1.krevia.id" />
              <CopyButton value="ns2.krevia.id" label={t('Salin', 'Copy')} />
            </CardContent>
          </Card>
          <div className="lg:col-span-2">
            <CodeEditor value={code} onChange={setCode} filename="wp-config.php" height="240px" onSave={() => toast.success(t('Berhasil menyimpan file', 'File saved'))} />
          </div>
          <div className="lg:col-span-2">
            {terminalOn ? (
              <Terminal url="/api/ui-kit/terminal" height="240px" welcome={t('Demo: tidak ada server terminal di halaman galeri.', 'Demo: there is no terminal server on the gallery page.')} reconnect={false} />
            ) : (
              <Card>
                <EmptyState compact icon={Server} title="Terminal" description={t('xterm dimuat saat dibutuhkan.', 'xterm is loaded on demand.')} action={<Button variant="outline" onClick={() => setTerminalOn(true)}>{t('Muat terminal', 'Load terminal')}</Button>} />
              </Card>
            )}
          </div>
        </div>
      </Demo>

      {/* Upload */}
      <Demo id="upload" title="FileDropzone">
        <FileDropzone
          uploader={(file, onProgress) =>
            (async () => {
              for (let p = 0; p <= 100; p += 20) {
                onProgress(p);
                await sleep(150);
              }
              return { name: file.name };
            })()
          }
          hint={t('Simulasi unggah — file tidak dikirim ke mana pun.', 'Simulated upload — files are not sent anywhere.')}
          onComplete={(r) => toast.success(t(`${r.filter((x) => x.ok).length} file berhasil diunggah`, `${r.filter((x) => x.ok).length} files uploaded`))}
        />
      </Demo>
    </div>
  );
}
