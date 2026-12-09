/** Shared types, constants and small helpers of the email module (no routes, no provisioning). */
import { all, get, json } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';

export const POSTFIX_DIR = '/etc/postfix/krevia';
export const POSTFIX_FILES = {
  virtualDomains: `${POSTFIX_DIR}/virtual_domains`,
  virtualMailboxes: `${POSTFIX_DIR}/virtual_mailboxes`,
  virtualAliases: `${POSTFIX_DIR}/virtual_aliases`,
  relayDomains: `${POSTFIX_DIR}/relay_domains`,
  recipientAccess: `${POSTFIX_DIR}/recipient_access`,
  senderAccess: `${POSTFIX_DIR}/sender_access`,
  senderLogin: `${POSTFIX_DIR}/sender_login`,
} as const;
/**
 * Postfix lookup tables list every mailbox, alias and sender login on the server: only root and Postfix may read them
 * (a tenant with shell/PHP access could otherwise enumerate all customers' addresses). postmap gives the .db the same
 * owner and mode as its source file. Postfix daemons open their tables as root before dropping privileges; group postfix
 * covers re-opens after the privilege drop.
 */
export const MAP_MODE = 0o640;
export const MAP_GROUP = 'postfix';
export const MAP_DIR_MODE = 0o750;
export const DOVECOT_DIR = '/etc/dovecot/krevia';
export const DOVECOT_PASSWD = `${DOVECOT_DIR}/passwd`;
export const SIEVEC = '/usr/bin/sievec';
export const SIEVE_FILE = '.dovecot.sieve';

export const MAX_FILTERS_PER_MAILBOX = 50;
export const MAX_LIST_MEMBERS = 500;
export const MAX_FORWARD_DESTINATIONS = 20;
export const DEFAULT_QUOTA_MB = 1024;

export type Routing = 'auto' | 'local' | 'remote' | 'backup';
export type EffectiveRouting = 'local' | 'remote' | 'backup';

export interface MailboxRow {
  id: number;
  account_id: number;
  domain_id: number;
  domain: string;
  local: string;
  address: string;
  password_hash: string;
  quota_mb: number;
  login_enabled: number;
  incoming_enabled: number;
  outgoing_enabled: number;
  usage_bytes: number;
  message_count: number;
  usage_updated_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EmailDomainRow {
  id: number;
  domain_id: number;
  account_id: number;
  routing: Routing;
  detected_routing: EffectiveRouting;
  detected_at: string | null;
  default_action: 'reject' | 'forward' | 'discard';
  default_target: string | null;
  default_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface ForwarderRow {
  id: number;
  account_id: number;
  domain_id: number;
  domain: string;
  local: string;
  address: string;
  destinations: string;
  created_at: string;
  updated_at: string;
}

export interface ResponderRow {
  id: number;
  account_id: number;
  mailbox_id: number;
  enabled: number;
  subject: string;
  body: string;
  interval_days: number;
  start_at: string | null;
  end_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FilterRow {
  id: number;
  account_id: number;
  mailbox_id: number;
  name: string;
  position: number;
  enabled: number;
  match_mode: 'all' | 'any';
  conditions: string;
  actions: string;
  created_at: string;
  updated_at: string;
}

export interface ListRow {
  id: number;
  account_id: number;
  domain_id: number;
  domain: string;
  local: string;
  address: string;
  title: string;
  description: string;
  owner_email: string;
  post_policy: 'members' | 'anyone' | 'owner';
  reply_to: 'list' | 'sender';
  subject_prefix: string;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export interface ListMemberRow {
  id: number;
  list_id: number;
  email: string;
  name: string;
  created_at: string;
}

export function mailRoot(account: Pick<AccountRow, 'home_dir'>): string {
  return `${account.home_dir}/mail`;
}

/** Server path of a mailbox's Maildir: /home/<user>/mail/<domain>/<local> */
export function maildirOf(account: Pick<AccountRow, 'home_dir'>, domain: string, local: string): string {
  return `${mailRoot(account)}/${domain}/${local}`;
}

export function destinationsOf(row: Pick<ForwarderRow, 'destinations'>): string[] {
  return json<string[]>(row.destinations, []);
}

export function effectiveRouting(ed: Pick<EmailDomainRow, 'routing' | 'detected_routing'> | undefined | null): EffectiveRouting {
  if (!ed || ed.routing === 'auto') return ed?.detected_routing ?? 'local';
  return ed.routing;
}

/** Domains of the account on which e-mail can be hosted (primary + addon). */
export function accountMailDomains(account: Pick<AccountRow, 'id'>): DomainRow[] {
  return all<DomainRow>("SELECT * FROM domains WHERE account_id = ? AND type IN ('primary', 'addon') ORDER BY CASE type WHEN 'primary' THEN 0 ELSE 1 END, name", account.id);
}

export function mailDomainOrFail(account: Pick<AccountRow, 'id'>, name: string): DomainRow {
  const d = get<DomainRow>("SELECT * FROM domains WHERE account_id = ? AND name = ? AND type IN ('primary', 'addon')", account.id, name);
  if (!d) {
    throw httpError.badRequest({
      id: `Domain ${name} tidak tersedia untuk email di akun ini. Pilih domain utama atau domain tambahan.`,
      en: `The domain ${name} cannot be used for email in this account. Pick the primary or an addon domain.`,
    });
  }
  return d;
}

/** Is this exact address already used by a mailbox, forwarder, list or a list's owner alias? */
export function addressTaken(address: string, except?: { table: 'mailbox' | 'forwarder' | 'list'; id: number }): boolean {
  const a = address.toLowerCase();
  const chk = (table: string, kind: string) => {
    const row = get<{ id: number }>(`SELECT id FROM ${table} WHERE address = ? COLLATE NOCASE`, a);
    return !!row && !(except && except.table === kind && except.id === row.id);
  };
  if (chk('email_mailboxes', 'mailbox') || chk('email_forwarders', 'forwarder') || chk('email_lists', 'list')) return true;
  const m = /^(.+)-owner@(.+)$/.exec(a);
  if (m && get('SELECT id FROM email_lists WHERE address = ? COLLATE NOCASE', `${m[1]}@${m[2]}`)) return true;
  return false;
}

export function addressTakenError(address: string) {
  return httpError.conflict({
    id: `Alamat ${address} sudah dipakai (kotak surat, forwarder, atau milis). Pilih nama lain.`,
    en: `The address ${address} is already in use (mailbox, forwarder or mailing list). Pick another name.`,
  });
}

export function pct(used: number, quota: number): number {
  if (!quota) return 0;
  return Math.min(100, Math.round((used / quota) * 1000) / 10);
}

export function usageMb(bytes: number): number {
  return Math.round((bytes / 1048576) * 100) / 100;
}
