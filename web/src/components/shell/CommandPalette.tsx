import { Command } from 'cmdk';
import {
  CornerDownLeft,
  Database,
  FileText,
  Globe,
  Languages,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  Mail,
  Moon,
  Network,
  Palette,
  Receipt,
  Search,
  Server,
  Sun,
  UserRound,
  VenetianMask,
  type LucideIcon,
} from 'lucide-react';
import { Dialog as RDialog, VisuallyHidden } from 'radix-ui';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Kbd, Spinner } from '@/components/ui';
import { isStaff, isSuperAdmin, logout, stopImpersonation, useMe } from '@/lib/auth';
import { setLocale, t, tm, useLocale } from '@/lib/i18n';
import { groupOf, pageUrl, visiblePages, type AccountLike, type RegisteredPage } from '@/lib/modules';
import { useApi, useDebouncedValue } from '@/lib/query';
import { useTheme } from '@/lib/theme';
import { setPaletteOpen, usePaletteOpen } from './nav';

const TYPE_ICONS: Record<string, LucideIcon> = {
  account: Server,
  domain: Globe,
  user: UserRound,
  email: Mail,
  mailbox: Mail,
  database: Database,
  ticket: LifeBuoy,
  dns: Network,
  zone: Network,
  invoice: Receipt,
  page: FileText,
};

const TYPE_LABELS: Record<string, { id: string; en: string }> = {
  account: { id: 'Akun hosting', en: 'Hosting account' },
  domain: { id: 'Domain', en: 'Domain' },
  user: { id: 'Pengguna', en: 'User' },
  email: { id: 'Email', en: 'Email' },
  mailbox: { id: 'Kotak surat', en: 'Mailbox' },
  database: { id: 'Database', en: 'Database' },
  ticket: { id: 'Tiket', en: 'Ticket' },
  dns: { id: 'DNS', en: 'DNS' },
  zone: { id: 'Zona DNS', en: 'DNS zone' },
  invoice: { id: 'Tagihan', en: 'Invoice' },
  page: { id: 'Halaman', en: 'Page' },
  package: { id: 'Paket', en: 'Package' },
};

const AREA_LABEL = { admin: { id: 'Admin', en: 'Admin' }, hosting: { id: 'Hosting', en: 'Hosting' }, account: { id: 'Akun saya', en: 'My account' } };

export interface CommandPaletteProps {
  /** Current hosting account (hosting area) — its pages are listed first. */
  accountId?: number;
  account?: AccountLike | null;
}

/** Ctrl/Cmd+K palette: pages, actions and global search. Mounted once by the app shell. */
export function CommandPalette({ accountId, account }: CommandPaletteProps) {
  const open = usePaletteOpen();
  const me = useMe();
  const navigate = useNavigate();
  const locale = useLocale();
  const { resolved, toggle } = useTheme();
  const [q, setQ] = useState('');
  const dq = useDebouncedValue(q.trim(), 250);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(!open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    if (!open) setQ('');
  }, [open]);

  const search = useApi<{ items: { type: string; title: string; subtitle?: string; url: string }[] }>(open && dq.length >= 2 ? '/api/search' : null, {
    params: { q: dq },
    keepPrevious: true,
    retry: false,
  });

  const hostingId = accountId ?? (me.accounts.length === 1 ? me.accounts[0]!.id : undefined);
  const pages = useMemo(() => {
    const out: { page: RegisteredPage; url: string }[] = [];
    const add = (list: RegisteredPage[], params: Record<string, number> = {}) => {
      for (const p of list) if (!p.path.includes(':')) out.push({ page: p, url: pageUrl(p, params) });
    };
    if (hostingId) add(visiblePages('hosting', me, accountId ? account : undefined, { navOnly: true }), { accountId: hostingId });
    if (isStaff(me)) add(visiblePages('admin', me, null, { navOnly: true }));
    add(visiblePages('account', me, null, { navOnly: true }));
    return out;
  }, [me, hostingId, accountId, account]);

  const go = (url: string) => {
    setPaletteOpen(false);
    navigate(url);
  };
  const run = (fn: () => void) => {
    setPaletteOpen(false);
    fn();
  };

  const results = dq.length >= 2 ? (search.data?.items ?? []) : [];

  return (
    <RDialog.Root open={open} onOpenChange={setPaletteOpen}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-overlay backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <RDialog.Content
          className="fixed top-[12vh] left-1/2 z-50 w-[min(94vw,640px)] -translate-x-1/2 overflow-hidden rounded-xl border border-line bg-surface shadow-xl outline-none data-[state=open]:animate-scale-in"
          aria-describedby={undefined}
        >
          <VisuallyHidden.Root>
            <RDialog.Title>{t('Cari fitur dan data', 'Search features and data')}</RDialog.Title>
          </VisuallyHidden.Root>
          <Command label={t('Palet perintah', 'Command palette')} loop className="flex max-h-[min(70vh,560px)] flex-col">
            <div className="flex items-center gap-3 border-b border-line px-4">
              <Search className="size-[18px] shrink-0 text-fg-subtle" aria-hidden />
              <Command.Input
                value={q}
                onValueChange={setQ}
                autoFocus
                placeholder={t('Cari halaman, akun, domain, email…', 'Search pages, accounts, domains, email…')}
                className="h-14 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-fg-subtle"
              />
              {search.isFetching && <Spinner size="sm" />}
              <Kbd>Esc</Kbd>
            </div>
            <Command.List className="flex-1 overflow-y-auto overscroll-contain p-2 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-fg-subtle [&_[cmdk-group-heading]]:uppercase">
              <Command.Empty className="px-4 py-10 text-center text-sm text-fg-muted">
                {dq.length >= 2 && search.isFetching ? t('Mencari…', 'Searching…') : t('Tidak ada hasil. Coba kata kunci lain.', 'No results. Try another keyword.')}
              </Command.Empty>

              {results.length > 0 && (
                <Command.Group forceMount heading={t('Hasil pencarian', 'Search results')}>
                  {results.map((r, i) => (
                    <Item key={`${r.url}-${i}`} value={`search ${r.type} ${r.title} ${r.subtitle ?? ''} ${dq}`} forceMount icon={TYPE_ICONS[r.type] ?? Search} onSelect={() => go(r.url)} hint={TYPE_LABELS[r.type] ? tm(TYPE_LABELS[r.type]) : r.type}>
                      <span className="truncate">{r.title}</span>
                      {r.subtitle && <span className="truncate text-[13px] text-fg-subtle">{r.subtitle}</span>}
                    </Item>
                  ))}
                </Command.Group>
              )}

              <Command.Group heading={t('Navigasi', 'Navigate')}>
                {isStaff(me) && (
                  <Item value="dashboard admin beranda" icon={LayoutDashboard} onSelect={() => go('/admin')} hint={tm(AREA_LABEL.admin)}>
                    {t('Dasbor admin', 'Admin dashboard')}
                  </Item>
                )}
                {hostingId && (
                  <Item value="beranda hosting home cpanel" icon={Server} onSelect={() => go(`/hosting/${hostingId}`)} hint={tm(AREA_LABEL.hosting)}>
                    {t('Beranda hosting', 'Hosting home')}
                  </Item>
                )}
                {me.accounts.length > 1 &&
                  me.accounts.map((a) => (
                    <Item key={`acc-${a.id}`} value={`akun hosting account ${a.username} ${a.primary_domain}`} icon={Server} onSelect={() => go(`/hosting/${a.id}`)} hint={a.username}>
                      {a.primary_domain || a.username}
                    </Item>
                  ))}
                {pages.map(({ page, url }) => (
                  <Item
                    key={page.id}
                    value={`${page.area} ${page.title.id} ${page.title.en} ${(page.keywords ?? []).join(' ')} ${groupOf(page.area, page.group).label.id}`}
                    icon={page.icon ?? groupOf(page.area, page.group).icon}
                    onSelect={() => go(url)}
                    hint={`${tm(AREA_LABEL[page.area])} · ${tm(groupOf(page.area, page.group).label)}`}
                  >
                    {tm(page.title)}
                  </Item>
                ))}
                {isSuperAdmin(me) && (
                  <Item value="ui kit komponen gallery design system" icon={Palette} onSelect={() => go('/admin/ui-kit')} hint="Admin">
                    {t('Galeri komponen UI', 'UI component gallery')}
                  </Item>
                )}
              </Command.Group>

              <Command.Group heading={t('Tindakan', 'Actions')}>
                <Item value="tema theme dark light gelap terang" icon={resolved === 'dark' ? Sun : Moon} onSelect={() => run(toggle)}>
                  {resolved === 'dark' ? t('Ganti ke mode terang', 'Switch to light mode') : t('Ganti ke mode gelap', 'Switch to dark mode')}
                </Item>
                <Item value="bahasa language english indonesia" icon={Languages} onSelect={() => run(() => setLocale(locale === 'id' ? 'en' : 'id'))}>
                  {locale === 'id' ? 'Switch to English' : 'Ganti ke Bahasa Indonesia'}
                </Item>
                {me.impersonator && (
                  <Item value="kembali impersonate stop" icon={VenetianMask} onSelect={() => run(() => void stopImpersonation())}>
                    {t('Kembali ke akun Anda', 'Back to your account')}
                  </Item>
                )}
                <Item value="keluar logout sign out" icon={LogOut} onSelect={() => run(() => void logout())}>
                  {t('Keluar', 'Sign out')}
                </Item>
              </Command.Group>
            </Command.List>
            <div className="hidden items-center gap-4 border-t border-line bg-surface-2 px-4 py-2 text-xs text-fg-subtle sm:flex">
              <span className="inline-flex items-center gap-1.5">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd> {t('pilih', 'move')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Kbd>
                  <CornerDownLeft className="size-3" />
                </Kbd>{' '}
                {t('buka', 'open')}
              </span>
              {q.trim().length < 2 && <span className="ml-auto hidden sm:inline">{t('Ketik minimal 2 huruf untuk mencari data', 'Type 2+ characters to search data')}</span>}
            </div>
          </Command>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

function Item({ value, icon: Icon, onSelect, children, hint, forceMount }: { value: string; icon: LucideIcon; onSelect: () => void; children: ReactNode; hint?: string; forceMount?: boolean }) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      forceMount={forceMount}
      className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-fg select-none data-[selected=true]:bg-primary-soft data-[selected=true]:text-primary-text"
    >
      <Icon className="size-[18px] shrink-0 opacity-70" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col">{children}</span>
      {hint && <span className="shrink-0 text-xs text-fg-subtle">{hint}</span>}
    </Command.Item>
  );
}
