import { useMe } from '@/lib/auth';

export interface TwoFactorState {
  enabled: boolean;
  pending_setup: boolean;
  enabled_at: string | null;
  recovery_codes_remaining: number;
  recovery_generated_at: string | null;
  required_by_policy: boolean;
}

export interface SecurityWarning {
  code: 'no_2fa' | 'few_recovery_codes' | 'old_password' | 'failed_logins' | 'many_sessions';
  level: 'info' | 'warning' | 'danger';
  message: string;
}

export interface SecurityOverview {
  two_factor: TwoFactorState;
  password: { changed_at: string | null; age_days: number | null };
  active_sessions: number;
  api_tokens: number;
  failed_logins_30d: number;
  last_login: { at: string | null; ip: string | null } | null;
  last_successful_login: { at: string | null; ip: string | null; label?: string } | null;
  warnings: SecurityWarning[];
}

export interface SessionRow {
  id: string;
  current: boolean;
  impersonated: boolean;
  ip: string | null;
  user_agent: string | null;
  browser: string | null;
  os: string | null;
  device: 'desktop' | 'mobile' | 'tablet' | 'api' | 'unknown';
  label: string;
  created_at: string;
  last_seen_at: string | null;
  expires_at: string | null;
}

export interface LoginAttempt {
  id: number;
  ip: string | null;
  success: boolean | number;
  reason: string;
  reason_label: string;
  browser: string | null;
  os: string | null;
  device: SessionRow['device'];
  label: string;
  user_agent: string | null;
  created_at: string;
}

export interface ActivityRow {
  id: number;
  action: string;
  target: string | null;
  account_id: number | null;
  details: Record<string, unknown> | null;
  ip: string | null;
  impersonated: boolean;
  created_at: string;
}

export interface ApiTokenRow {
  id: number;
  name: string;
  prefix: string;
  read_only: boolean;
  ip_allowlist: string[];
  account: { id: number; username: string; primary_domain: string } | null;
  last_used_at: string | null;
  expires_at: string | null;
  expired: boolean;
  status: 'active' | 'expired';
  created_at: string;
}

export interface NotificationRow {
  id: number;
  level: 'info' | 'success' | 'warning' | 'danger';
  title: string;
  body: string | null;
  link: string | null;
  read: boolean;
  read_at: string | null;
  created_at: string;
}

export interface NotificationCategory {
  key: string;
  label: string;
  description: string;
  email: boolean;
  locked: boolean;
}

/** Security-sensitive endpoints are refused for API tokens and while impersonating. */
export function useSessionOnly() {
  const me = useMe();
  return { apiToken: me.apiToken, impersonating: !!me.impersonator, blocked: me.apiToken || !!me.impersonator };
}
