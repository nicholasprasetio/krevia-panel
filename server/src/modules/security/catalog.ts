/** Static catalogues + settings shapes of the security module. */
import { registerSettingDefaults, getSetting } from '../../core/settings.ts';
import type { AccountRow } from '../../core/types.ts';

export const MAX_BLOCKED_IPS = 1000;
export const MAX_SSH_KEYS = 20;

export interface AiBot {
  key: string;
  name: string;
  vendor: string;
  purpose: 'training' | 'assistant' | 'search';
  /** user-agent token matched by nginx (case-insensitive); null = robots.txt token only (no UA to match) */
  ua: string | null;
}

export const AI_BOTS: AiBot[] = [
  { key: 'gptbot', name: 'GPTBot', vendor: 'OpenAI', purpose: 'training', ua: 'GPTBot' },
  { key: 'chatgpt-user', name: 'ChatGPT-User', vendor: 'OpenAI', purpose: 'assistant', ua: 'ChatGPT-User' },
  { key: 'oai-searchbot', name: 'OAI-SearchBot', vendor: 'OpenAI', purpose: 'search', ua: 'OAI-SearchBot' },
  { key: 'claudebot', name: 'ClaudeBot', vendor: 'Anthropic', purpose: 'training', ua: 'ClaudeBot' },
  { key: 'claude-web', name: 'Claude-Web', vendor: 'Anthropic', purpose: 'assistant', ua: 'Claude-Web' },
  { key: 'anthropic-ai', name: 'anthropic-ai', vendor: 'Anthropic', purpose: 'training', ua: 'anthropic-ai' },
  { key: 'claude-user', name: 'Claude-User', vendor: 'Anthropic', purpose: 'assistant', ua: 'Claude-User' },
  { key: 'claude-searchbot', name: 'Claude-SearchBot', vendor: 'Anthropic', purpose: 'search', ua: 'Claude-SearchBot' },
  { key: 'ccbot', name: 'CCBot', vendor: 'Common Crawl', purpose: 'training', ua: 'CCBot' },
  { key: 'google-extended', name: 'Google-Extended', vendor: 'Google', purpose: 'training', ua: null },
  { key: 'applebot-extended', name: 'Applebot-Extended', vendor: 'Apple', purpose: 'training', ua: null },
  { key: 'perplexitybot', name: 'PerplexityBot', vendor: 'Perplexity', purpose: 'search', ua: 'PerplexityBot' },
  { key: 'perplexity-user', name: 'Perplexity-User', vendor: 'Perplexity', purpose: 'assistant', ua: 'Perplexity-User' },
  { key: 'bytespider', name: 'Bytespider', vendor: 'ByteDance', purpose: 'training', ua: 'Bytespider' },
  { key: 'amazonbot', name: 'Amazonbot', vendor: 'Amazon', purpose: 'training', ua: 'Amazonbot' },
  { key: 'meta-externalagent', name: 'meta-externalagent', vendor: 'Meta', purpose: 'training', ua: 'meta-externalagent' },
  { key: 'facebookbot', name: 'FacebookBot', vendor: 'Meta', purpose: 'training', ua: 'FacebookBot' },
  { key: 'cohere-ai', name: 'cohere-ai', vendor: 'Cohere', purpose: 'training', ua: 'cohere-ai' },
  { key: 'diffbot', name: 'Diffbot', vendor: 'Diffbot', purpose: 'training', ua: 'Diffbot' },
  { key: 'imagesiftbot', name: 'ImagesiftBot', vendor: 'Imagesift', purpose: 'training', ua: 'ImagesiftBot' },
  { key: 'omgilibot', name: 'Omgilibot', vendor: 'Webz.io', purpose: 'training', ua: 'Omgili' },
  { key: 'youbot', name: 'YouBot', vendor: 'You.com', purpose: 'search', ua: 'YouBot' },
  { key: 'timpibot', name: 'Timpibot', vendor: 'Timpi', purpose: 'training', ua: 'Timpibot' },
  { key: 'duckassistbot', name: 'DuckAssistBot', vendor: 'DuckDuckGo', purpose: 'assistant', ua: 'DuckAssistBot' },
  { key: 'mistralai-user', name: 'MistralAI-User', vendor: 'Mistral', purpose: 'assistant', ua: 'MistralAI-User' },
  { key: 'ai2bot', name: 'AI2Bot', vendor: 'Allen Institute', purpose: 'training', ua: 'AI2Bot' },
];
export const AI_BOT_KEYS = new Set(AI_BOTS.map((b) => b.key));
export const AI_PRESETS: Record<string, string[]> = {
  training: AI_BOTS.filter((b) => b.purpose === 'training').map((b) => b.key),
  all: AI_BOTS.map((b) => b.key),
};

export interface ModsecSettings {
  enabled: boolean;
  /** On = block, DetectionOnly = log only */
  mode: 'On' | 'DetectionOnly';
  crs: boolean;
  paranoia: 1 | 2 | 3 | 4;
  anomaly_threshold: number;
}
export interface SshSettings {
  port: number;
  permit_root_login: 'yes' | 'prohibit-password' | 'no';
  password_authentication: boolean;
  max_auth_tries: number;
}
export interface FirewallState {
  enabled: boolean;
  default_incoming: 'deny' | 'allow' | 'reject';
  default_outgoing: 'deny' | 'allow' | 'reject';
  logging: 'off' | 'low' | 'medium' | 'high' | 'full';
}
export interface BruteforceSettings {
  enabled: boolean;
  ip_max_failures: number;
  window_minutes: number;
  block_minutes: number;
  notify_staff: boolean;
}
export interface MalwareSettings {
  schedule: 'off' | 'daily' | 'weekly';
  hour: number;
  auto_quarantine: boolean;
  max_filesize_mb: number;
  notify_staff: boolean;
  last_scheduled_at: string | null;
}

registerSettingDefaults<ModsecSettings>('security_modsec', { enabled: false, mode: 'On', crs: true, paranoia: 1, anomaly_threshold: 5 });
registerSettingDefaults<SshSettings>('security_ssh', { port: 22, permit_root_login: 'prohibit-password', password_authentication: true, max_auth_tries: 4 });
registerSettingDefaults<FirewallState>('security_firewall', { enabled: false, default_incoming: 'deny', default_outgoing: 'allow', logging: 'low' });
registerSettingDefaults<BruteforceSettings>('security_bruteforce', { enabled: true, ip_max_failures: 10, window_minutes: 15, block_minutes: 30, notify_staff: true });
registerSettingDefaults<MalwareSettings>('security_malware', { schedule: 'off', hour: 3, auto_quarantine: false, max_filesize_mb: 25, notify_staff: true, last_scheduled_at: null });

export const modsecSettings = () => getSetting<ModsecSettings>('security_modsec');
export const sshSettings = () => getSetting<SshSettings>('security_ssh');
export const firewallState = () => getSetting<FirewallState>('security_firewall');
export const bruteforceSettings = () => getSetting<BruteforceSettings>('security_bruteforce');
export const malwareSettings = () => getSetting<MalwareSettings>('security_malware');

export const MODSEC_MAIN_CONF = '/etc/nginx/krevia/modsec/main.conf';
/** http{}-level include: the rule set is parsed once for all vhosts (sites only switch `modsecurity on`). */
export const MODSEC_HTTP_CONF = '/etc/nginx/conf.d/krevia-modsec.conf';
export const CRS_SETUP_CONF = '/etc/modsecurity/crs/crs-setup.conf';
export const CRS_RULES_GLOB = '/usr/share/modsecurity-crs/rules/*.conf';
export const MODSEC_AUDIT_LOG = '/var/log/krevia/modsec_audit.log';

export function accountSshInfo(account: AccountRow) {
  return { port: sshSettings().port, username: account.username };
}
