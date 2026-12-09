import { SearchX } from 'lucide-react';
import { Link } from 'react-router';
import { Card, EmptyState } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { PageIcon, pageUrl, type PageGroup, type RegisteredPage } from '@/lib/modules';

export function matchesPage(p: RegisteredPage, q: string) {
  if (!q) return true;
  const hay = [p.title.id, p.title.en, p.description?.id, p.description?.en, ...(p.keywords ?? [])].join(' ').toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((w) => hay.includes(w));
}

/** cPanel-style category cards with icon tiles (used by the hosting home and the admin welcome page). */
export function FeatureGrid({ groups, params = {}, query = '' }: { groups: PageGroup[]; params?: Record<string, number | string>; query?: string }) {
  const filtered = groups.map((g) => ({ ...g, pages: g.pages.filter((p) => matchesPage(p, query.trim())) })).filter((g) => g.pages.length);
  if (!filtered.length)
    return (
      <EmptyState
        compact
        icon={SearchX}
        title={{ id: 'Fitur tidak ditemukan', en: 'No feature found' }}
        description={t(`Tidak ada fitur yang cocok dengan “${query}”. Coba kata lain, misalnya “email” atau “backup”.`, `Nothing matches “${query}”. Try another word, e.g. “email” or “backup”.`)}
        className="rounded-xl border border-dashed border-line py-12"
      />
    );
  return (
    <div className="grid gap-5">
      {filtered.map(({ group, pages }) => (
        <Card key={group.key} className="overflow-hidden">
          <div className="flex items-center gap-2.5 border-b border-line px-5 py-3.5">
            <group.icon className="size-[18px] text-fg-subtle" aria-hidden />
            <h2 className="text-[15px] font-semibold text-fg">{tm(group.label)}</h2>
            <span className="ml-auto text-xs text-fg-subtle">{pages.length}</span>
          </div>
          <ul className="grid grid-cols-2 gap-1 p-2 sm:grid-cols-3 xl:grid-cols-4">
            {pages.map((p) => (
              <li key={p.id}>
                <Link to={pageUrl(p, params)} className="kp-focus group flex h-full items-center gap-3 rounded-lg p-3 transition-colors hover:bg-surface-2" title={tm(p.description) || undefined}>
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary-text transition-transform group-hover:scale-105">
                    <PageIcon page={p} className="size-5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm leading-snug font-medium text-fg group-hover:text-primary-text">{tm(p.title)}</span>
                    {p.badge && <span className="mt-0.5 inline-block rounded bg-success-soft px-1.5 text-[10px] font-semibold text-success uppercase">{tm(p.badge)}</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </div>
  );
}
