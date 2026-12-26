import { Ellipsis, Menu, Search, X } from 'lucide-react';
import { Dialog as RDialog, VisuallyHidden } from 'radix-ui';
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Kbd, PageLoader, SimModeBadge } from '@/components/ui';
import { useMe } from '@/lib/auth';
import { t, tm, type Text } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { RouteErrorBoundary } from '@/app/ErrorBoundary';
import { CommandPalette, type CommandPaletteProps } from './CommandPalette';
import { ImpersonationBanner } from './ImpersonationBanner';
import { setPaletteOpen, useSidebarCollapsed, type NavSection } from './nav';
import { Sidebar } from './Sidebar';
import { LocaleToggle, NotificationsBell, ThemeToggle, UserMenu } from './widgets';

export interface ShellCrumb {
  label: Text;
  to?: string;
}

export interface AppShellProps {
  area: 'admin' | 'hosting' | 'account';
  brand: (opts: { collapsed: boolean }) => ReactNode;
  sections: NavSection[];
  sidebarFooter?: ReactNode;
  crumbs: ShellCrumb[];
  /** Topbar element after the breadcrumbs (account switcher…). */
  topbarExtra?: ReactNode;
  /** Full-width element above the page content (e.g. suspended banner). */
  banner?: ReactNode;
  palette?: CommandPaletteProps;
  /** Page content (defaults to <Outlet/>). */
  children?: ReactNode;
  /**
   * The current route is a registered page this user cannot see in the navigation (e.g. hidden by
   * a missing package feature): highlight no sidebar item instead of its parent path.
   */
  noActiveNav?: boolean;
}

/**
 * Topbar breadcrumbs (md and up; on phones the page title is enough). The full trail is shown
 * whenever it fits. Only when it really overflows the space left in the topbar (measured with a
 * ResizeObserver against an invisible, untruncated copy of the trail) do the middle crumbs collapse
 * into a "…" menu; if even "first / … / page" does not fit, the first crumb joins the menu too. The
 * current page is truncated only as the very last resort.
 */
function Breadcrumbs({ crumbs }: { crumbs: ShellCrumb[] }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLOListElement>(null);
  // 0 = full trail, 1 = middle crumbs folded into "…", 2 = first crumb folded too (only the page left).
  const [level, setLevel] = useState<0 | 1 | 2>(0);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const measure = measureRef.current;
    if (!box || !measure) return;
    const update = () => {
      const avail = box.clientWidth;
      // clientWidth is 0 while hidden (below md): keep the last decision.
      if (avail <= 0) return;
      const items = [...measure.children] as HTMLElement[];
      const w = (el?: HTMLElement) => (el ? el.getBoundingClientRect().width : 0);
      const fold = 48; // "/ …" item incl. gaps
      const lastW = w(items[items.length - 1]);
      const l1 = items.length > 2 ? w(items[0]) + fold + lastW : measure.scrollWidth;
      setLevel(measure.scrollWidth <= avail ? 0 : l1 <= avail || items.length < 2 ? 1 : 2);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(box);
    ro.observe(measure);
    return () => ro.disconnect();
  }, [crumbs.length]);
  if (!crumbs.length) return null;
  const first = crumbs[0]!;
  const last = crumbs[crumbs.length - 1]!;
  const middle = crumbs.length > 2 ? crumbs.slice(1, -1) : [];
  const sep = (
    <span className="shrink-0 text-fg-subtle/60" aria-hidden>
      /
    </span>
  );
  const crumbEl = (c: ShellCrumb, cls?: string) =>
    c.to ? (
      <Link to={c.to} className={cn('kp-focus truncate rounded text-fg-muted hover:text-fg', cls)} title={tm(c.label)}>
        {tm(c.label)}
      </Link>
    ) : (
      <span className={cn('truncate text-fg-muted', cls)} title={tm(c.label)}>
        {tm(c.label)}
      </span>
    );
  const collapsed = level > 0;
  const hideFirst = level === 2 && crumbs.length > 1;
  const folded = hideFirst ? [first, ...middle] : collapsed ? middle : [];
  const fold = folded.length > 0;
  return (
    <div ref={boxRef} className="relative min-w-0 overflow-hidden">
      {/* Invisible natural-width copy of the full trail, used only for measuring. */}
      <ol ref={measureRef} aria-hidden className="pointer-events-none invisible absolute top-0 left-0 hidden w-max items-center gap-1.5 whitespace-nowrap text-[13px] md:flex">
        {crumbs.map((c, i) => (
          <li key={i} className={cn('flex items-center gap-1.5', i === crumbs.length - 1 && 'font-semibold')}>
            {i > 0 && <span>/</span>}
            <span>{tm(c.label)}</span>
          </li>
        ))}
      </ol>
      <ol className="hidden min-w-0 items-center gap-1.5 text-[13px] md:flex">
        {crumbs.length > 1 && !hideFirst && <li className={cn('flex items-center', collapsed ? 'min-w-[2.5rem] max-w-[14rem] shrink-[4]' : 'min-w-0 shrink')}>{crumbEl(first)}</li>}
        {fold && (
          <li className="flex shrink-0 items-center gap-1.5">
            {!hideFirst && sep}
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <button type="button" className="kp-focus grid h-6 w-7 place-items-center rounded text-fg-muted hover:bg-surface-3 hover:text-fg" aria-label={t('Tampilkan lokasi lengkap', 'Show full path')}>
                  <Ellipsis className="size-4" aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-44">
                {folded.map((c, i) =>
                  c.to ? (
                    <DropdownMenuItem key={i} asChild>
                      <Link to={c.to}>{tm(c.label)}</Link>
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem key={i} disabled>
                      {tm(c.label)}
                    </DropdownMenuItem>
                  ),
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        )}
        {!fold &&
          middle.map((c, i) => (
            <li key={i} className="flex min-w-0 shrink items-center gap-1.5">
              {sep}
              {crumbEl(c)}
            </li>
          ))}
        <li className="flex min-w-0 items-center gap-1.5">
          {crumbs.length > 1 && sep}
          <span className="truncate font-semibold text-fg" aria-current="page" title={tm(last.label)}>
            {tm(last.label)}
          </span>
        </li>
      </ol>
    </div>
  );
}

/** Sidebar + topbar frame shared by the admin, hosting and account areas. */
export function AppShell({ area, brand, sections, sidebarFooter, crumbs, topbarExtra, banner, palette, children, noActiveNav }: AppShellProps) {
  const me = useMe();
  const collapsed = useSidebarCollapsed();
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();

  useEffect(() => setMobileOpen(false), [location.pathname]);
  useEffect(() => {
    document.getElementById('kp-main')?.scrollTo({ top: 0 });
    window.scrollTo({ top: 0 });
  }, [location.pathname]);

  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#kp-main" className="sr-only z-[60] rounded-md bg-primary px-3 py-2 text-white focus:not-sr-only focus:fixed focus:top-2 focus:left-2">
        {t('Langsung ke konten', 'Skip to content')}
      </a>
      <ImpersonationBanner />
      <div className="flex flex-1">
        {/* desktop sidebar: the aside stretches to the full page height (navy background all the way
            down, also in full-page screenshots); the inner panel sticks to the viewport and scrolls itself */}
        <aside className="hidden shrink-0 bg-nav lg:block" aria-label={t('Menu', 'Menu')}>
          <div className="sticky top-0 h-dvh">
            <Sidebar area={area} brand={brand({ collapsed })} sections={sections} footer={sidebarFooter} collapsed={collapsed} noActive={noActiveNav} />
          </div>
        </aside>

        {/* mobile drawer */}
        <RDialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
          <RDialog.Portal>
            <RDialog.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=open]:animate-fade-in lg:hidden" />
            <RDialog.Content className="fixed inset-y-0 left-0 z-50 w-[min(86vw,300px)] shadow-xl outline-none data-[state=closed]:animate-slide-out-left data-[state=open]:animate-slide-in-left lg:hidden" aria-describedby={undefined}>
              <VisuallyHidden.Root>
                <RDialog.Title>{t('Menu navigasi', 'Navigation menu')}</RDialog.Title>
              </VisuallyHidden.Root>
              <Sidebar area={area} brand={brand({ collapsed: false })} sections={sections} footer={sidebarFooter} mobile noActive={noActiveNav} onNavigate={() => setMobileOpen(false)} />
              <RDialog.Close className="kp-focus absolute top-4 right-3 grid size-8 place-items-center rounded-md text-nav-fg hover:bg-nav-hover hover:text-white" aria-label={t('Tutup menu', 'Close menu')}>
                <X className="size-5" />
              </RDialog.Close>
            </RDialog.Content>
          </RDialog.Portal>
        </RDialog.Root>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center gap-2 border-b border-line bg-surface/85 px-3 backdrop-blur-md supports-[backdrop-filter]:bg-surface/75 sm:px-5">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="kp-focus grid size-9 place-items-center rounded-md text-fg-muted hover:bg-surface-3 hover:text-fg lg:hidden"
              aria-label={t('Buka menu', 'Open menu')}
            >
              <Menu className="size-5" />
            </button>
            <nav aria-label={t('Lokasi halaman', 'Breadcrumb')} className="min-w-0 flex-1">
              <Breadcrumbs crumbs={crumbs} />
            </nav>
            {topbarExtra}
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="kp-focus hidden h-9 items-center gap-2 rounded-lg border border-line bg-surface-2 pr-1.5 pl-3 text-[13px] text-fg-subtle transition-colors hover:border-line-strong hover:text-fg-muted md:flex md:w-44 xl:w-56 2xl:w-72"
            >
              <Search className="size-4" aria-hidden />
              <span className="flex-1 text-left">{t('Cari…', 'Search…')}</span>
              <Kbd>Ctrl K</Kbd>
            </button>
            <button type="button" onClick={() => setPaletteOpen(true)} className="kp-focus grid size-9 place-items-center rounded-md text-fg-muted hover:bg-surface-3 md:hidden" aria-label={t('Cari', 'Search')}>
              <Search className="size-[18px]" />
            </button>
            {me.mode === 'sim' && <SimModeBadge className="hidden sm:inline-flex" />}
            <NotificationsBell />
            <LocaleToggle className="hidden sm:inline-flex" />
            <ThemeToggle className="hidden sm:inline-flex" />
            <UserMenu />
          </header>
          {banner}
          <main id="kp-main" tabIndex={-1} className="flex-1 outline-none">
            <div className="mx-auto w-full max-w-[1400px] px-4 pt-5 pb-6 sm:px-6 sm:py-6 lg:px-8 lg:py-8">
              <RouteErrorBoundary resetKey={location.pathname}>
                <Suspense fallback={<PageLoader />}>{children ?? <Outlet />}</Suspense>
              </RouteErrorBoundary>
            </div>
          </main>
          <footer className="border-t border-line px-4 py-4 text-center text-xs text-fg-subtle sm:px-8">
            © {new Date().getFullYear()} PT Prasetio Kreasi Digital · Krevia Panel
          </footer>
        </div>
      </div>
      <CommandPalette {...palette} />
    </div>
  );
}
