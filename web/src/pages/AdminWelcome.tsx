import { BookOpen, Boxes, FlaskConical, Palette, Search, ShieldCheck, UserRound } from 'lucide-react';
import { useState } from 'react';
import { FeatureGrid } from '@/components/shell/FeatureGrid';
import { setPaletteOpen } from '@/components/shell/nav';
import { Alert, Button, Card, EmptyState, Input, Kbd } from '@/components/ui';
import { isSuperAdmin, roleLabel, useMe, useMeta } from '@/lib/auth';
import { t, tm } from '@/lib/i18n';
import { useAreaPages } from '@/lib/modules';

/** Fallback /admin home until the settings module provides the real dashboard. */
export default function AdminWelcome() {
  const me = useMe();
  const meta = useMeta().data;
  const { pages, groups } = useAreaPages('admin');
  const [query, setQuery] = useState('');
  const name = me.user.name?.split(' ')[0] || me.user.username;
  const hour = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: 'Asia/Jakarta' }).format(new Date()));
  const greet = hour < 11 ? t('Selamat pagi', 'Good morning') : hour < 15 ? t('Selamat siang', 'Good afternoon') : hour < 18 ? t('Selamat sore', 'Good afternoon') : t('Selamat malam', 'Good evening');

  return (
    <div className="grid gap-6">
      <section className="relative overflow-hidden rounded-2xl bg-[#14263e] p-6 text-white shadow-md sm:p-8">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(700px_300px_at_100%_0%,rgba(47,107,255,0.5),transparent_65%)]" />
        <div className="relative max-w-2xl">
          <p className="text-sm font-medium text-[#9fbaff]">{tm(roleLabel(me.user.role))}</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight sm:text-3xl">
            {greet}, {name}!
          </h1>
          <p className="mt-2 text-[15px] text-[#c9d5e6]">
            {t('Ini pusat kendali server Anda. Kelola akun hosting, paket, domain, email dan keamanan dari satu tempat.', 'This is your server control center. Manage hosting accounts, packages, domains, email and security in one place.')}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button variant="secondary" icon={Search} onClick={() => setPaletteOpen(true)} className="bg-white/12 text-white hover:bg-white/20">
              {t('Cari apa saja', 'Search anything')} <Kbd className="ml-1 border-white/20 bg-white/10 text-white">Ctrl K</Kbd>
            </Button>
            <Button variant="secondary" icon={UserRound} to="/account/profile" className="bg-white/12 text-white hover:bg-white/20">
              {t('Profil saya', 'My profile')}
            </Button>
          </div>
        </div>
      </section>

      {meta?.mode === 'sim' && (
        <Alert tone="warning" icon={FlaskConical} title={t('Panel berjalan dalam Mode Simulasi', 'The panel is running in Simulation mode')}>
          {t(
            'Semua fitur bisa dicoba dengan aman: perubahan disimpan di database panel dan sandbox, tanpa menyentuh layanan server sungguhan.',
            'Every feature can be tried safely: changes are stored in the panel database and sandbox without touching real server services.',
          )}
        </Alert>
      )}

      {pages.length > 0 ? (
        <>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-fg-subtle" aria-hidden />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Cari fitur admin…', 'Find an admin feature…')} aria-label={t('Cari fitur admin', 'Find an admin feature')} className="h-12 rounded-xl pl-12 text-[15px] shadow-sm" />
          </div>
          <FeatureGrid groups={groups.map((g) => ({ ...g, pages: g.pages.filter((p) => p.path !== '') })).filter((g) => g.pages.length)} query={query} />
        </>
      ) : (
        <EmptyState
          icon={Boxes}
          title={{ id: 'Modul sedang disiapkan', en: 'Modules are on their way' }}
          description={{ id: 'Halaman admin (akun, paket, DNS, email, keamanan, dan lainnya) akan muncul otomatis di menu begitu modulnya terpasang.', en: 'Admin pages (accounts, packages, DNS, email, security and more) appear in the menu automatically once their modules are installed.' }}
          className="rounded-xl border border-dashed border-line bg-surface py-16"
        />
      )}

      <div className="grid gap-4 md:grid-cols-3">
        <Card className="p-5">
          <ShieldCheck className="mb-3 size-6 text-success" aria-hidden />
          <h2 className="font-semibold text-fg">{t('Amankan akun Anda', 'Secure your account')}</h2>
          <p className="mt-1 text-sm text-fg-muted">
            {me.user.totp_enabled ? t('Verifikasi dua langkah sudah aktif. Mantap!', 'Two-step verification is on. Nice!') : t('Aktifkan verifikasi dua langkah agar akun admin tidak mudah dibobol.', 'Turn on two-step verification so your admin account is harder to break into.')}
          </p>
          <Button variant="link" to="/account/security" className="mt-2">
            {t('Buka pengaturan keamanan', 'Open security settings')}
          </Button>
        </Card>
        <Card className="p-5">
          <BookOpen className="mb-3 size-6 text-info" aria-hidden />
          <h2 className="font-semibold text-fg">{t('Versi panel', 'Panel version')}</h2>
          <p className="mt-1 text-sm text-fg-muted">
            Krevia Panel {meta?.version ? `v${meta.version}` : ''} · {meta?.mode === 'linux' ? t('Mode Linux (server sungguhan)', 'Linux mode (real server)') : t('Mode Simulasi', 'Simulation mode')}
          </p>
        </Card>
        {isSuperAdmin(me) && (
          <Card className="p-5">
            <Palette className="mb-3 size-6 text-primary-text" aria-hidden />
            <h2 className="font-semibold text-fg">{t('Galeri komponen UI', 'UI component gallery')}</h2>
            <p className="mt-1 text-sm text-fg-muted">{t('Semua komponen antarmuka Krevia dalam satu halaman, untuk peninjau dan pengembang.', 'Every Krevia interface component on one page, for reviewers and developers.')}</p>
            <Button variant="link" to="/admin/ui-kit" className="mt-2">
              {t('Buka galeri', 'Open gallery')}
            </Button>
          </Card>
        )}
      </div>
    </div>
  );
}
