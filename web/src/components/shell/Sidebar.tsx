import { ChevronDown, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, matchPath } from 'react-router';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger, Tooltip } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { readClosedSections, setSidebarCollapsed, writeClosedSections, type NavItem, type NavSection } from './nav';

export interface SidebarProps {
  area: string;
  brand: ReactNode;
  sections: NavSection[];
  /** Content pinned to the bottom (e.g. "Kembali ke Admin"). */
  footer?: ReactNode;
  /** Icon-only rail (desktop). */
  collapsed?: boolean;
  /** Mobile drawer variant (always expanded, no collapse button). */
  mobile?: boolean;
  /** Highlight no item (the current route is a page hidden from this user's navigation). */
  noActive?: boolean;
  onNavigate?: () => void;
}

function matches(pathname: string, item: NavItem) {
  return !!matchPath({ path: item.to, end: !!item.end }, pathname);
}

/** The one active link: the longest matching path, so 'dns/template' does not also light up 'dns'. */
function activeItemKey(pathname: string, sections: NavSection[]): string | undefined {
  let best: NavItem | undefined;
  for (const s of sections) for (const i of s.items) if (matches(pathname, i) && (!best || i.to.length > best.to.length)) best = i;
  return best?.key;
}

/** Navy navigation sidebar used by every area. */
export function Sidebar({ area, brand, sections: rawSections, footer, collapsed = false, mobile, noActive, onNavigate }: SidebarProps) {
  const { pathname } = useLocation();
  // a labelled group with exactly one visible page is rendered as one flat link (no "Profil > Profil")
  const sections = rawSections.map((s) => (s.label && s.items.length === 1 ? { ...s, label: undefined } : s));
  const activeKey = noActive ? undefined : activeItemKey(pathname, sections);
  const activeSection = sections.find((s) => s.label && s.items.some((i) => i.key === activeKey))?.key;
  const [closed, setClosed] = useState<string[]>(() => readClosedSections(area));

  // always reveal the section of the current page
  useEffect(() => {
    if (activeSection && closed.includes(activeSection)) setClosed((c) => c.filter((k) => k !== activeSection));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection]);

  const toggle = (key: string) =>
    setClosed((c) => {
      const next = c.includes(key) ? c.filter((k) => k !== key) : [...c, key];
      writeClosedSections(area, next);
      return next;
    });

  const rail = collapsed && !mobile;

  return (
    <div className={cn('flex h-full flex-col bg-nav text-nav-fg', mobile ? 'w-full' : rail ? 'w-[72px]' : 'w-64')}>
      <div className={cn('flex h-16 shrink-0 items-center border-b border-nav-line', rail ? 'justify-center px-2' : 'px-5')}>{brand}</div>

      <nav aria-label={t('Navigasi utama', 'Main navigation')} className={cn('flex-1 overflow-y-auto overscroll-contain py-3 [scrollbar-color:rgb(255_255_255/0.15)_transparent]', rail ? 'px-2' : 'px-3')}>
        {sections.map((section) => {
          if (!section.items.length) return null;
          if (!section.label)
            return (
              <ul key={section.key} className="mb-2 grid gap-0.5">
                {section.items.map((item) => (
                  <li key={item.key}>
                    <SideLink item={item} active={item.key === activeKey} rail={rail} onNavigate={onNavigate} />
                  </li>
                ))}
              </ul>
            );
          const Icon = section.icon;
          const isOpen = !closed.includes(section.key);
          const hasActive = section.key === activeSection;
          if (rail)
            return (
              <DropdownMenu key={section.key} modal={false}>
                <Tooltip content={tm(section.label)} side="right">
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={tm(section.label)}
                      className={cn(
                        'kp-focus mb-0.5 grid h-10 w-full place-items-center rounded-lg transition-colors hover:bg-nav-hover hover:text-white data-[state=open]:bg-nav-hover',
                        hasActive && 'bg-primary/20 text-white',
                      )}
                    >
                      {Icon && <Icon className="size-5" aria-hidden />}
                    </button>
                  </DropdownMenuTrigger>
                </Tooltip>
                <DropdownMenuContent side="right" align="start" sideOffset={10} className="min-w-56">
                  <DropdownMenuLabel>{tm(section.label)}</DropdownMenuLabel>
                  {section.items.map((item) => (
                    <DropdownMenuItem key={item.key} asChild icon={item.icon}>
                      <Link to={item.to} onClick={onNavigate} aria-current={item.key === activeKey ? 'page' : undefined} {...(item.newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
                        {tm(item.label)}
                      </Link>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            );
          return (
            <div key={section.key} className="mb-1">
              <button
                type="button"
                onClick={() => toggle(section.key)}
                aria-expanded={isOpen}
                className={cn(
                  'kp-focus group flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-[13px] font-semibold transition-colors hover:bg-nav-hover hover:text-white',
                  hasActive ? 'text-white' : 'text-nav-fg',
                )}
              >
                {Icon && <Icon className="size-[18px] shrink-0 opacity-80" aria-hidden />}
                <span className="flex-1 truncate">{tm(section.label)}</span>
                <ChevronDown className={cn('size-4 shrink-0 opacity-50 transition-transform duration-200', !isOpen && '-rotate-90')} aria-hidden />
              </button>
              {isOpen && (
                <ul className="mt-0.5 mb-2 ml-[21px] grid gap-0.5 border-l border-nav-line pl-2.5">
                  {section.items.map((item) => (
                    <li key={item.key}>
                      <SideLink item={item} active={item.key === activeKey} sub onNavigate={onNavigate} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </nav>

      {(footer || !mobile) && (
        <div className={cn('shrink-0 border-t border-nav-line p-3', rail && 'px-2')}>
          {footer && !rail && <div className="mb-2">{footer}</div>}
          {!mobile && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(!collapsed)}
              className={cn(
                'kp-focus flex h-9 w-full items-center gap-3 rounded-lg px-3 text-[13px] font-medium text-nav-fg transition-colors hover:bg-nav-hover hover:text-white',
                rail && 'justify-center px-0',
              )}
              aria-label={rail ? t('Perluas menu', 'Expand menu') : t('Ciutkan menu', 'Collapse menu')}
            >
              {rail ? <ChevronsRight className="size-[18px]" /> : <ChevronsLeft className="size-[18px]" />}
              {!rail && <span>{t('Ciutkan menu', 'Collapse menu')}</span>}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function SideLink({ item, active, rail, sub, onNavigate }: { item: NavItem; active: boolean; rail?: boolean; sub?: boolean; onNavigate?: () => void }) {
  const Icon = item.icon;
  const link = (
    <Link
      to={item.to}
      onClick={onNavigate}
      {...(item.newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'kp-focus group relative flex items-center gap-3 rounded-lg font-medium transition-colors',
        rail ? 'h-10 justify-center' : sub ? 'h-8 px-2.5 text-[13px]' : 'h-9 px-3 text-[13.5px]',
        active ? 'bg-primary text-white shadow-sm shadow-primary/30' : 'text-nav-fg hover:bg-nav-hover hover:text-white',
      )}
    >
      {!sub && <Icon className={cn('shrink-0', rail ? 'size-5' : 'size-[18px]')} aria-hidden />}
      {!rail && <span className="flex-1 truncate">{tm(item.label)}</span>}
      {!rail && item.badge && <span className="rounded-full bg-white/12 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-white">{tm(item.badge)}</span>}
    </Link>
  );
  return rail ? (
    <Tooltip content={tm(item.label)} side="right">
      {link}
    </Tooltip>
  ) : (
    link
  );
}
