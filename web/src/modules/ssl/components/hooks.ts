import { useApi, type ListResponse } from '@/lib/query';
import type { SslKey, StatusItem, StatusResponse } from '../api';

/** Domains that own a site (aliases are covered by their parent and cannot take a certificate). */
export function useSiteDomains(accountId: number, enabled = true) {
  const q = useApi<StatusResponse>(enabled ? `/api/accounts/${accountId}/ssl/status` : null, { params: { perPage: 100 } });
  const sites: StatusItem[] = (q.data?.items ?? []).filter((d) => !d.covered_by);
  return { ...q, sites };
}

export function useSslKeys(accountId: number, enabled = true) {
  const q = useApi<ListResponse<SslKey>>(enabled ? `/api/accounts/${accountId}/ssl/keys` : null);
  return { ...q, keys: q.data?.items ?? [] };
}
