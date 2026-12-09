/** devtools — API types and tiny helpers shared by the pages of this module. */
import { t } from '@/lib/i18n';
export type Runtime = 'node' | 'python' | 'ruby';

export interface EnvItem {
  key: string;
  value: string;
  secret?: boolean;
}

export interface AppItem {
  id: number;
  account_id: number;
  name: string;
  runtime: Runtime;
  runtime_version: string;
  domain_id: number | null;
  domain: string | null;
  url_path: string;
  url: string | null;
  app_root: string;
  startup_file: string | null;
  start_command: string | null;
  mode: 'production' | 'development';
  port: number;
  env: EnvItem[];
  enabled: boolean;
  autostart: boolean;
  status: 'running' | 'stopped' | 'failed' | string;
  unit: string | null;
  last_started_at: string | null;
  last_install_at: string | null;
  created_at: string;
  updated_at: string;
  warnings?: Array<{ id: string; en: string } | string>;
  account?: { id: number; username: string };
}

export interface RuntimeInfo {
  runtime: Runtime;
  version: string;
  full_version: string;
  binary: string;
  default: boolean;
}

export interface RuntimesResponse {
  items: RuntimeInfo[];
  defaults: Record<Runtime, string>;
}

export interface GitKey {
  id: number;
  name: string;
  public_key: string;
  fingerprint: string;
  created_at: string;
  used_by: Array<{ id: number; name: string }>;
}

export interface GitRepo {
  id: number;
  name: string;
  path: string;
  remote_url: string | null;
  branch: string;
  key_id: number | null;
  key_name: string | null;
  auto_deploy: boolean;
  status: 'cloning' | 'ready' | 'error' | string;
  error: string | null;
  head_sha: string | null;
  head_short: string | null;
  head_subject: string | null;
  last_deploy_at: string | null;
  last_deploy_status: string | null;
  push_url: string | null;
  created_at: string;
  updated_at: string;
  deploying?: boolean;
}

export interface GitCommit {
  sha: string;
  short: string;
  author: string;
  date: string;
  subject: string;
}

export interface GitRepoDetail extends GitRepo {
  current_branch: string | null;
  branches: { local: string[]; remote: string[] };
  dirty_files: string[] | number;
  commits: GitCommit[];
  deploy_config: { file: string; valid: boolean; tasks: string[]; errors: Array<{ id: string; en: string } | string> } | null;
  hook: { enabled: boolean; url_template: string | null };
  missing?: boolean;
}

export interface Deployment {
  id: number;
  repo_id: number;
  trigger: 'manual' | 'webhook' | 'push' | string;
  status: 'running' | 'success' | 'failed' | string;
  from_sha: string | null;
  to_sha: string | null;
  branch: string | null;
  commit_subject: string | null;
  tasks_run: number;
  started_at: string;
  finished_at: string | null;
  log?: string;
}

export interface CronJob {
  id: number;
  name: string;
  schedule: string;
  command: string;
  output: 'mail' | 'discard' | 'log';
  enabled: boolean;
  last_run_at: string | null;
  last_exit_code: number | null;
  log_path: string | null;
  warnings?: Array<{ id: string; en: string } | string>;
  created_at: string;
  updated_at: string;
}

export interface CronPreset {
  key: string;
  schedule: string;
  label: { id: string; en: string };
}

export interface CronRun {
  id: number;
  cron_id: number;
  trigger: string;
  exit_code: number | null;
  output: string;
  duration_ms: number;
  started_at: string;
  success: boolean;
}

export interface RedisOverview {
  enabled: boolean;
  max_mb: number;
  default_mb?: number;
  status?: 'running' | 'stopped' | string;
  maxmemory_mb?: number;
  socket_path?: string;
  connect?: { socket: string; host: string; port: number; url_template: string };
  unit?: string;
  created_at?: string;
  stats?: { used_memory_mb: number; keys: number; uptime_seconds: number; connected_clients: number } | null;
  password?: string;
  password_note?: string;
}

export interface TerminalInfo {
  websocket: boolean;
  path: string;
  mode: 'linux' | 'sim' | string;
  shell_access: boolean;
  active: number;
  max_sessions: number;
  idle_minutes: number;
}

export interface TerminalSession {
  id: string;
  account_id: number | null;
  user_id: number | null;
  username: string | null;
  scope: 'account' | 'root' | string;
  mode: string;
  ip: string | null;
  bytes_in: number;
  bytes_out: number;
  started_at: string;
  ended_at: string | null;
  end_reason: string | null;
  active: boolean;
}

export const MASK = '••••••••';

export function msgText(m: { id: string; en: string } | string, locale: 'id' | 'en'): string {
  return typeof m === 'string' ? m : m[locale];
}

export const RUNTIME_LABEL: Record<string, string> = { node: 'Node.js', python: 'Python', ruby: 'Ruby' };

/** Startup file the server uses when `startup_file` is empty. */
export const DEFAULT_STARTUP: Record<string, string> = { node: 'app.js', python: 'app.py', ruby: 'app.rb' };

export function modeLabel(mode: string): string {
  return mode === 'production' ? t('Produksi', 'Production') : mode === 'development' ? t('Pengembangan', 'Development') : mode;
}
