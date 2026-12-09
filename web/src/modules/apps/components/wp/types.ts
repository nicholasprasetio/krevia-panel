import { useApi } from '@/lib/query';
import { appsBase, type Install } from '../../api';

export interface WpOverview {
  version: string;
  latest_version: string;
  core_update: string | null;
  site_url: string;
  home_url: string;
  title: string;
  search_visible: boolean;
  php_version: string;
  db_size_mb: number;
  maintenance: boolean;
  debug: { enabled: boolean; log: boolean; display: boolean };
  auto_update: { core: 'off' | 'minor' | 'all'; plugins: boolean; themes: boolean };
  admins: { id: number; username: string; email: string }[];
  plugins: { total: number; active: number; updates: number };
  themes: { total: number; active: string | null; updates: number };
  woocommerce: { version: string; active: boolean } | null;
}

export interface WpItem {
  name: string;
  title: string;
  status: 'active' | 'inactive' | string;
  version: string;
  update: 'available' | 'none' | string;
  update_version: string | null;
  auto_update: 'on' | 'off' | string;
}

export interface WpCtx {
  accountId: number;
  install: Install;
  /** `/api/accounts/:a/apps/installs/:id/wp` */
  wp: string;
  watchJob: (w: { id: number; title: string; success: string }) => void;
  login: (username?: string) => void;
}

export const wpUrl = (accountId: number, installId: number) => `${appsBase(accountId)}/installs/${installId}/wp`;

export function useWpOverview(wp: string, enabled = true) {
  return useApi<WpOverview>(enabled ? `${wp}/overview` : null, { staleTime: 5_000 });
}
