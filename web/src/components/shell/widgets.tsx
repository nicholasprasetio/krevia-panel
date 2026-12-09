import { Bell, CheckCheck, KeyRound, Languages, LogOut, Monitor, Moon, ShieldCheck, Sun, UserRound, ArrowLeftRight, LayoutDashboard, Server } from 'lucide-react';
import { useNavigate } from 'react-router';
import {
  Avatar,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
} from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { isStaff, logout, refreshMe, roleLabel, useMe, useServerModule } from '@/lib/auth';
import { formatRelative } from '@/lib/format';
import { setLocale, t, tm, useLocale } from '@/lib/i18n';
import { hasPage } from '@/lib/modules';
import { invalidate, useApi } from '@/lib/query';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

export function LocaleToggle({ className }: { className?: string }) {
  const locale = useLocale();
  return (
    <button
      type="button"
      onClick={() => setLocale(locale === 'id' ? 'en' : 'id')}
      className={cn('kp-focus inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-semibold text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg', className)}
      aria-label={t('Ganti bahasa ke English', 'Switch language to Bahasa Indonesia')}
      title={t('Ganti bahasa', 'Switch language')}
    >
      <Languages className="size-4" aria-hidden />
      {locale === 'id' ? 'ID' : 'EN'}
    </button>
  );
}

export function ThemeToggle({ className }: { className?: string }) {
  const { resolved, toggle } = useTheme();
  return <IconButton variant="ghost" icon={resolved === 'dark' ? Sun : Moon} label={resolved === 'dark' ? t('Mode terang', 'Light mode') : t('Mode gelap', 'Dark mode')} onClick={toggle} className={className} />;
}

interface Notification {
  id: number;
  level: 'info' | 'success' | 'warning' | 'danger';
  title: string;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

const levelDot = { info: 'bg-info-solid', success: 'bg-success-solid', warning: 'bg-warning-solid', danger: 'bg-danger-solid' };

/** Bell with unread notifications. Hides itself when the notifications API is not available. */
export function NotificationsBell() {
  const me = useMe();
  const navigate = useNavigate();
  const available = useServerModule('me');
  const q = useApi<{ items: Notification[]; total?: number }>(available ? '/api/me/notifications' : null, { params: { unread: 1, perPage: 8 }, retry: false, staleTime: 60_000, refetchInterval: 90_000 });
  if (!available || (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 405))) return null;
  const items = q.data?.items ?? [];
  const count = Math.max(me.unreadNotifications ?? 0, q.data?.total ?? items.length);
  const markRead = async (n: Notification) => {
    try {
      await api.post(`/api/me/notifications/${n.id}/read`);
    } catch {
      /* ignore */
    }
    void invalidate('/api/me/notifications');
    void refreshMe();
    if (n.link) navigate(n.link);
  };
  const readAll = async () => {
    try {
      await api.post('/api/me/notifications/read-all');
    } catch {
      /* ignore */
    }
    void invalidate('/api/me/notifications');
    void refreshMe();
  };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="kp-focus relative grid size-9 place-items-center rounded-md text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg"
          aria-label={count ? t(`Notifikasi (${count} belum dibaca)`, `Notifications (${count} unread)`) : t('Notifikasi', 'Notifications')}
        >
          <Bell className="size-[18px]" />
          {count > 0 && (
            <span className="absolute top-1 right-1 grid h-4 min-w-4 place-items-center rounded-full bg-danger-solid px-1 text-[10px] font-bold text-white ring-2 ring-surface">{count > 9 ? '9+' : count}</span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(92vw,380px)] p-0">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="text-sm font-semibold text-fg">{t('Notifikasi', 'Notifications')}</div>
          {items.length > 0 && (
            <button type="button" onClick={readAll} className="kp-focus inline-flex items-center gap-1 rounded text-xs font-semibold text-primary-text hover:underline">
              <CheckCheck className="size-3.5" /> {t('Tandai semua dibaca', 'Mark all read')}
            </button>
          )}
        </div>
        <div className="max-h-96 overflow-y-auto">
          {q.isLoading ? (
            <div className="grid place-items-center py-10">
              <Spinner />
            </div>
          ) : items.length === 0 ? (
            <div className="px-6 py-10 text-center">
              <Bell className="mx-auto mb-2 size-6 text-fg-subtle" />
              <div className="text-sm font-medium text-fg">{t('Semua sudah terbaca', 'You are all caught up')}</div>
              <div className="text-[13px] text-fg-subtle">{t('Notifikasi baru akan muncul di sini.', 'New notifications will show up here.')}</div>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {items.map((n) => (
                <li key={n.id}>
                  <button type="button" onClick={() => markRead(n)} className="kp-focus flex w-full gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2">
                    <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', levelDot[n.level] ?? levelDot.info)} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-fg">{n.title}</span>
                      {n.body && <span className="line-clamp-2 block text-[13px] text-fg-muted">{n.body}</span>}
                      <span className="mt-0.5 block text-xs text-fg-subtle">{formatRelative(n.created_at)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {hasPage('account', 'notifications') && (
          <div className="border-t border-line p-2">
            <button type="button" onClick={() => navigate('/account/notifications')} className="kp-focus w-full rounded-md py-2 text-center text-[13px] font-semibold text-primary-text hover:bg-surface-2">
              {t('Lihat semua notifikasi', 'View all notifications')}
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Avatar menu: profile, security, API tokens, language, theme, area switch, logout. */
export function UserMenu() {
  const me = useMe();
  const navigate = useNavigate();
  const locale = useLocale();
  const { theme, setTheme } = useTheme();
  const name = me.user.name || me.user.username;
  const staff = isStaff(me);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="kp-focus flex items-center gap-2 rounded-full p-0.5 pr-0.5 transition-colors hover:bg-surface-3 sm:pr-2.5" aria-label={t('Menu akun', 'Account menu')}>
          <Avatar name={name} size="sm" />
          <span className="hidden max-w-[140px] truncate text-[13px] font-semibold text-fg sm:block">{name}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <div className="flex items-center gap-3 px-2 py-2">
          <Avatar name={name} size="md" />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-fg">{name}</div>
            <div className="truncate text-xs text-fg-subtle">
              {me.user.email} · {tm(roleLabel(me.user.role))}
            </div>
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem icon={UserRound} onSelect={() => navigate('/account/profile')}>
          {t('Profil', 'Profile')}
        </DropdownMenuItem>
        <DropdownMenuItem icon={ShieldCheck} onSelect={() => navigate('/account/security')}>
          {t('Keamanan', 'Security')}
        </DropdownMenuItem>
        <DropdownMenuItem icon={KeyRound} onSelect={() => navigate('/account/api-tokens')}>
          {t('Token API', 'API tokens')}
        </DropdownMenuItem>
        {staff ? (
          <DropdownMenuItem icon={LayoutDashboard} onSelect={() => navigate('/admin')}>
            {t('Panel admin', 'Admin panel')}
          </DropdownMenuItem>
        ) : me.accounts.length > 0 ? (
          <DropdownMenuItem icon={Server} onSelect={() => navigate(me.accounts.length === 1 ? `/hosting/${me.accounts[0]!.id}` : '/hosting')}>
            {t('Hosting saya', 'My hosting')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t('Tampilan', 'Appearance')}</DropdownMenuLabel>
        <div className="grid grid-cols-3 gap-1 px-1.5 pb-1.5">
          {(
            [
              ['light', Sun, t('Terang', 'Light')],
              ['dark', Moon, t('Gelap', 'Dark')],
              ['system', Monitor, t('Sistem', 'System')],
            ] as const
          ).map(([v, Icon, label]) => (
            <button
              key={v}
              type="button"
              onClick={() => setTheme(v)}
              aria-pressed={theme === v}
              className={cn(
                'kp-focus flex flex-col items-center gap-1 rounded-md py-2 text-[11px] font-semibold transition-colors',
                theme === v ? 'bg-primary-soft text-primary-text' : 'text-fg-muted hover:bg-surface-3',
              )}
            >
              <Icon className="size-4" /> {label}
            </button>
          ))}
        </div>
        <DropdownMenuItem icon={ArrowLeftRight} onSelect={() => setLocale(locale === 'id' ? 'en' : 'id')}>
          {locale === 'id' ? 'Switch to English' : 'Ganti ke Bahasa Indonesia'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem icon={LogOut} danger onSelect={() => void logout()}>
          {t('Keluar', 'Sign out')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
