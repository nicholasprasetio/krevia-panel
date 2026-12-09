import { Gauge, Globe, LifeBuoy, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { LocaleToggle, ThemeToggle } from '@/components/shell/widgets';
import { BrandLogo, SimModeBadge } from '@/components/ui';
import { useMeta } from '@/lib/auth';
import { t } from '@/lib/i18n';

const HIGHLIGHTS = [
  { icon: Gauge, title: { id: 'Semua dalam satu panel', en: 'Everything in one panel' }, body: { id: 'Domain, email, database, file, SSL dan backup — rapi dan mudah ditemukan.', en: 'Domains, email, databases, files, SSL and backups — tidy and easy to find.' } },
  { icon: ShieldCheck, title: { id: 'Aman sejak awal', en: 'Secure by default' }, body: { id: 'Verifikasi dua langkah, SSL otomatis, dan pemindaian keamanan bawaan.', en: 'Two-step verification, automatic SSL and built-in security scans.' } },
  { icon: Globe, title: { id: 'Bahasa Indonesia & English', en: 'Indonesian & English' }, body: { id: 'Bahasa yang jelas dan ramah, tanpa istilah yang membingungkan.', en: 'Clear, friendly wording without confusing jargon.' } },
  { icon: LifeBuoy, title: { id: 'Bantuan saat dibutuhkan', en: 'Help when you need it' }, body: { id: 'Tiket dukungan dan panduan langsung dari panel.', en: 'Support tickets and guides right inside the panel.' } },
];

/** Split layout for login / setup / password pages. */
export function AuthLayout({ children, wide }: { children: ReactNode; wide?: boolean }) {
  const meta = useMeta().data;
  const b = meta?.branding;
  return (
    <div className="flex min-h-dvh bg-canvas">
      <aside className="relative hidden w-[46%] max-w-[640px] flex-col justify-between overflow-hidden bg-[#14263e] p-10 text-white lg:flex xl:p-14">
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div className="absolute inset-0 bg-[radial-gradient(1200px_600px_at_-10%_-10%,rgba(47,107,255,0.45),transparent_60%),radial-gradient(800px_500px_at_120%_110%,rgba(20,184,166,0.22),transparent_60%)]" />
          <div className="absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.045)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.045)_1px,transparent_1px)] bg-[size:44px_44px] [mask-image:radial-gradient(ellipse_at_30%_20%,black_30%,transparent_75%)]" />
        </div>
        <div className="relative">
          <BrandLogo tone="light" size={36} />
        </div>
        <div className="relative max-w-md">
          <h2 className="text-[34px] leading-[1.15] font-bold tracking-tight">{b?.tagline || t('Kelola hosting tanpa ribet.', 'Hosting management, without the hassle.')}</h2>
          <p className="mt-3 text-[15px] text-[#b8c6d9]">
            {t('Panel kontrol modern untuk pelanggan, reseller dan administrator server.', 'A modern control panel for customers, resellers and server administrators.')}
          </p>
          <ul className="mt-9 grid gap-5">
            {HIGHLIGHTS.map((h) => (
              <li key={h.title.en} className="flex gap-3.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-white/10 ring-1 ring-white/15">
                  <h.icon className="size-[18px] text-[#9fbaff]" aria-hidden />
                </span>
                <span>
                  <span className="block text-[15px] font-semibold">{t(h.title.id, h.title.en)}</span>
                  <span className="block text-sm text-[#b8c6d9]">{t(h.body.id, h.body.en)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div className="relative text-xs text-[#8fa3bd]">
          © {new Date().getFullYear()} {b?.company_name || 'PT Prasetio Kreasi Digital'} · Krevia Panel {meta?.version ? `v${meta.version}` : ''}
        </div>
      </aside>

      <main className="flex flex-1 flex-col">
        <div className="flex items-center justify-between gap-2 px-4 py-4 sm:px-8">
          <div className="lg:hidden">
            <BrandLogo size={30} />
          </div>
          <div className="ml-auto flex items-center gap-1">
            {meta?.mode === 'sim' && <SimModeBadge compact className="mr-1" />}
            <LocaleToggle />
            <ThemeToggle />
          </div>
        </div>
        <div className="flex flex-1 items-center justify-center px-4 pb-10 sm:px-8">
          <div className={wide ? 'w-full max-w-xl' : 'w-full max-w-[400px]'}>{children}</div>
        </div>
        <div className="px-4 pb-6 text-center text-xs text-fg-subtle lg:hidden">© {new Date().getFullYear()} PT Prasetio Kreasi Digital</div>
      </main>
    </div>
  );
}
