import { useMemo, useState } from 'react';
import {
  Activity, ArrowUpRight, BookOpen, ExternalLink, FileSearch, Gauge, Globe, Lock, Mail, Network, Search, ShieldCheck, Waypoints, Wrench,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Badge, Button, Card, CardContent, CardHeader, EmptyState, Input, PageHeader } from '@/components/ui';
import { t } from '@/lib/i18n';

type Msg = { id: string; en: string };
interface Tool { path: string; name: Msg; desc: Msg; icon: LucideIcon; pro?: boolean }
interface Group { key: string; label: Msg; tools: Tool[] }

/** Link that signs the user in to NicholAI (existing SSO) and lands on the given NicholAI path. */
export const nicholaiSso = (path = '/') => '/api/integrations/nicholai/sso' + (path && path !== '/' ? '?next=' + encodeURIComponent(path) : '');

const GROUPS: Group[] = [
  {
    key: 'domain', label: { id: 'Domain & DNS', en: 'Domains & DNS' },
    tools: [
      { path: '/tool/domain-health', name: { id: 'Pemeriksa Domain Lengkap', en: 'Full Domain Troubleshooter' }, desc: { id: 'Status DNS, web, SSL, email, dan blacklist dalam satu laporan.', en: 'DNS, web, SSL, mail and blacklist status in one report.' }, icon: Activity },
      { path: '/dns/', name: { id: 'DNS & Email Checker', en: 'DNS & Email Checker' }, desc: { id: 'Lihat ke mana DNS mengarahkan website dan email masuk.', en: 'See where DNS sends your website traffic and incoming email.' }, icon: Globe },
      { path: '/tool/dns-checker', name: { id: 'DNS & Server Checker', en: 'DNS & Server Checker' }, desc: { id: 'Propagasi DNS di 10 resolver publik dan detail server.', en: 'DNS propagation on 10 public resolvers plus server details.' }, icon: Network },
      { path: '/tool/dns-lookup', name: { id: 'DNS Record Lookup', en: 'DNS Record Lookup' }, desc: { id: 'Lihat record A, AAAA, CNAME, MX, TXT, dan NS.', en: 'Look up A, AAAA, CNAME, MX, TXT and NS records.' }, icon: Search },
      { path: '/tool/rdap', name: { id: 'WHOIS Domain (RDAP)', en: 'Domain WHOIS (RDAP)' }, desc: { id: 'Registrar, status, nameserver, dan tanggal kedaluwarsa.', en: 'Registrar, status, nameservers and expiry dates.' }, icon: FileSearch },
      { path: '/tool/dns-compare', name: { id: 'Perbandingan Perubahan DNS', en: 'DNS Change Comparison' }, desc: { id: 'Bandingkan record dan TTL antara dua snapshot.', en: 'Spot record and TTL changes between two snapshots.' }, icon: Network, pro: true },
    ],
  },
  {
    key: 'mail', label: { id: 'Email', en: 'Email' },
    tools: [
      { path: '/tool/mx-lookup', name: { id: 'MX Lookup', en: 'MX Lookup' }, desc: { id: 'Server email mana yang menerima email domain.', en: 'Which mail servers receive mail for the domain.' }, icon: Mail },
      { path: '/tool/spf-check', name: { id: 'Pemeriksa SPF', en: 'SPF Record Check' }, desc: { id: 'Baca aturan server yang boleh mengirim email.', en: 'See the rules for servers that can send using the domain.' }, icon: Mail },
      { path: '/tool/dkim', name: { id: 'Pemeriksa DKIM', en: 'Public DKIM Lookup' }, desc: { id: 'Cek record TXT DKIM untuk selector tertentu.', en: 'Check the DKIM TXT record for a selector.' }, icon: Mail },
      { path: '/tool/dmarc-check', name: { id: 'Pemeriksa DMARC', en: 'DMARC Record Check' }, desc: { id: 'Lihat kebijakan domain untuk email yang gagal autentikasi.', en: "See the domain's policy for mail that fails authentication." }, icon: Mail },
      { path: '/tool/maildiag', name: { id: 'Diagnostik Email Domain', en: 'Mail Diagnostic Suite' }, desc: { id: 'Routing email masuk dan kebijakan SPF/DMARC.', en: 'Inbound mail routing and SPF/DMARC policies.' }, icon: Mail, pro: true },
      { path: '/tool/header', name: { id: 'Analisis Header Email', en: 'Email Header Analyzer' }, desc: { id: 'Hop pengiriman, hasil autentikasi, dan waktu.', en: 'Delivery hops, authentication results and timing.' }, icon: Mail },
    ],
  },
  {
    key: 'ssl', label: { id: 'SSL & Keamanan', en: 'SSL & Security' },
    tools: [
      { path: '/tool/ssl-score', name: { id: 'Skor SSL/TLS', en: 'SSL/TLS Score' }, desc: { id: 'Nilai A+–F, skor, dan temuan beserta perbaikan.', en: 'A+–F grade, score and findings with fixes.' }, icon: Lock },
      { path: '/tool/tls', name: { id: 'Inspektur TLS Domain', en: 'Domain TLS Inspector' }, desc: { id: 'Protokol, cipher, dan sertifikat hasil negosiasi.', en: 'Negotiated protocol, cipher and certificate.' }, icon: Lock },
      { path: '/tool/cert', name: { id: 'Inspektur Sertifikat PEM', en: 'PEM Certificate Inspector' }, desc: { id: 'Subject, issuer, masa berlaku, dan respons.', en: 'Subject, issuer, validity and response.' }, icon: Lock },
      { path: '/ssl-tools/', name: { id: 'Toolkit SSL', en: 'SSL Toolkit' }, desc: { id: 'Decode CSR/CRT dan cocokkan sertifikat dengan private key.', en: 'Decode CSR/CRT and match a certificate with its private key.' }, icon: Lock },
      { path: '/ssl-converter', name: { id: 'Konverter Sertifikat SSL', en: 'SSL Certificate Converter' }, desc: { id: 'Konversi sertifikat publik atau P7B ke format lain.', en: 'Convert a public certificate or P7B chain.' }, icon: Lock },
      { path: '/tool/website-security', name: { id: 'Cek Keamanan Website', en: 'Website Security Check' }, desc: { id: 'Skor hardening, nilai header, dan kode perbaikan.', en: 'Hardening score, header grade and fix code.' }, icon: ShieldCheck },
      { path: '/tool/headers', name: { id: 'Audit Header Respons', en: 'Response Header Review' }, desc: { id: 'Header keamanan yang ada di respons.', en: 'Security headers present in the response.' }, icon: ShieldCheck },
      { path: '/tool/reputation', name: { id: 'Reputasi IP · AbuseIPDB', en: 'IP Reputation · AbuseIPDB' }, desc: { id: 'Skor AbuseIPDB dan jumlah laporan 90 hari.', en: 'AbuseIPDB score and 90-day report count.' }, icon: ShieldCheck },
    ],
  },
  {
    key: 'web', label: { id: 'Web & Jaringan', en: 'Web & Network' },
    tools: [
      { path: '/tool/trace', name: { id: 'Pelacak Redirect HTTP', en: 'HTTP Redirect Tracer' }, desc: { id: 'Telusuri hop redirect HTTPS sampai host tujuan.', en: 'Follow HTTPS redirect hops to the final host.' }, icon: Waypoints },
      { path: '/tool/uptime', name: { id: 'Is It Down? Cek Website', en: 'Is It Down? Website Check' }, desc: { id: 'Status HTTP dan waktu respons dari server ini.', en: 'HTTP status and response time from this server.' }, icon: Gauge },
      { path: '/tool/port-check', name: { id: 'Pemeriksa Port Server', en: 'Server Port Checker' }, desc: { id: 'Port terbuka/tertutup dan detail layanan.', en: 'Open/closed ports and service details.' }, icon: Network },
      { path: '/tool/ptr-lookup', name: { id: 'Reverse DNS (PTR)', en: 'Reverse DNS (PTR)' }, desc: { id: 'Hostname yang dipublikasikan untuk alamat IPv4/IPv6.', en: 'Find the hostname published for an IPv4 or IPv6 address.' }, icon: Network },
      { path: '/ip-saya', name: { id: 'IP Saya', en: 'My IP' }, desc: { id: 'Alamat IP publik dan operator jaringan Anda.', en: 'Your public IP address and network operator.' }, icon: Globe },
      { path: '/status', name: { id: 'Status GitHub & Cloudflare', en: 'GitHub & Cloudflare Status' }, desc: { id: 'Ringkasan insiden GitHub dan Cloudflare.', en: 'Incident summary from GitHub and Cloudflare.' }, icon: Activity },
    ],
  },
];

export default function NicholaiTools() {
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return GROUPS;
    return GROUPS.map((g) => ({ ...g, tools: g.tools.filter((x) => [x.name.id, x.name.en, x.desc.id, x.desc.en, x.path].some((s) => s.toLowerCase().includes(needle))) })).filter((g) => g.tools.length);
  }, [q]);

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Wrench}
        title="NicholAI Tools"
        description={t(
          'Alat NicholAI untuk memeriksa domain, DNS, email, SSL, dan keamanan website. Setiap alat dibuka di tab baru dan Anda langsung masuk ke NicholAI lewat akun panel ini.',
          'NicholAI tools to check domains, DNS, email, SSL and website security. Each tool opens in a new tab and signs you in to NicholAI with this panel account.',
        )}
        actions={
          <>
            <Button href={nicholaiSso('/')} iconRight={ExternalLink}>{t('Buka NicholAI', 'Open NicholAI')}</Button>
            <Button href={nicholaiSso('/cari')} variant="outline" icon={Search}>{t('Semua alat', 'All tools')}</Button>
          </>
        }
      />

      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Cari alat NicholAI…', 'Search NicholAI tools…')} aria-label={t('Cari alat NicholAI', 'Search NicholAI tools')} className="pl-9" />
      </div>

      {groups.length === 0 && <EmptyState icon={Search} title={t('Tidak ada alat yang cocok', 'No matching tools')} description={t('Coba kata kunci lain, atau buka semua alat di NicholAI.', 'Try another keyword, or open all tools on NicholAI.')} />}

      {groups.map((g) => (
        <section key={g.key} aria-labelledby={'nai-' + g.key} className="grid gap-3">
          <h2 id={'nai-' + g.key} className="text-[15px] font-semibold text-fg">{t(g.label.id, g.label.en)}</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {g.tools.map((tool) => {
              const Icon = tool.icon;
              return (
                <a
                  key={tool.path}
                  href={nicholaiSso(tool.path)}
                  target="_blank"
                  rel="noopener"
                  className="kp-focus group flex items-start gap-3 rounded-xl border border-line bg-surface p-4 transition hover:border-primary/40 hover:shadow-sm"
                >
                  <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary"><Icon className="size-[18px]" aria-hidden /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-fg">
                      {t(tool.name.id, tool.name.en)}
                      {tool.pro && <Badge tone="info" size="sm">Pro</Badge>}
                    </span>
                    <span className="mt-1 block text-[13px] leading-snug text-fg-muted">{t(tool.desc.id, tool.desc.en)}</span>
                  </span>
                  <ArrowUpRight className="size-4 shrink-0 text-fg-muted transition group-hover:text-primary" aria-hidden />
                </a>
              );
            })}
          </div>
        </section>
      ))}

      <Card>
        <CardHeader icon={BookOpen} title={t('Panduan & bantuan', 'Guides & help')} />
        <CardContent className="flex flex-wrap gap-2">
          <Button href={nicholaiSso('/panduan/')} variant="outline" size="sm" iconRight={ExternalLink}>{t('Panduan langkah demi langkah', 'Step-by-step guides')}</Button>
          <Button href={nicholaiSso('/id/layanan')} variant="outline" size="sm" iconRight={ExternalLink}>{t('NicholAI Site Rescue', 'NicholAI Site Rescue')}</Button>
          <Button href={nicholaiSso('/status')} variant="outline" size="sm" iconRight={ExternalLink}>{t('Status layanan', 'Service status')}</Button>
        </CardContent>
      </Card>
    </div>
  );
}
