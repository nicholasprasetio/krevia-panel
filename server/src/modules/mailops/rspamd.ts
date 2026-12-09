/** Renders and applies the Rspamd configuration owned by mailops, plus the global move-to-Junk Sieve script. */
import { all } from '../../core/db.ts';
import { accountLimits } from '../../core/features.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { listMailDomains } from '../email/service.ts';
import { renderDkimConf } from './dkim.ts';
import {
  HEADER, RSPAMD_LOCAL, SIEVEC, SIEVE_BEFORE_DIR, SIEVE_BEFORE_FILE, mailopsSettings, q, rate, rspamdReload, rspamdValidate, serial,
  stateSet, writeTransaction, type FileSpec,
} from './common.ts';
import { renderSettingsConf, renderSieve } from './spam.ts';

interface LimitOverride { id: number; scope: 'mailbox' | 'domain'; target: string; per_hour: number; note: string | null }
export const limitOverrides = () => all<LimitOverride>('SELECT * FROM mailops_limit_overrides ORDER BY scope, target');

/** Effective domain limits: explicit overrides win over package limits. */
export function packageDomainLimits(): { domain: string; per_hour: number; account_id: number }[] {
  if (!mailopsSettings().outbound.use_package_limits) return [];
  const out: { domain: string; per_hour: number; account_id: number }[] = [];
  for (const a of all<AccountRow>('SELECT * FROM accounts ORDER BY id')) {
    const perHour = Number(accountLimits(a).max_emails_per_hour ?? 0);
    for (const d of listMailDomains(a)) out.push({ domain: d.toLowerCase(), per_hour: perHour, account_id: a.id });
  }
  return out;
}

const ids = (items: string[]) => items.map((i) => `'${i.replace(/'/g, '')}'`).join(', ');

export function renderRatelimit(): string {
  const s = mailopsSettings().outbound;
  const overrides = limitOverrides();
  const mailboxMap = new Map<string, number>();
  const domainMap = new Map<string, number>();
  for (const p of packageDomainLimits()) domainMap.set(p.domain, p.per_hour);
  for (const o of overrides) (o.scope === 'mailbox' ? mailboxMap : domainMap).set(o.target.toLowerCase(), o.per_hour);
  const blocks: string[] = [];
  const group = (map: Map<string, number>) => {
    const g = new Map<number, string[]>();
    for (const [t, n] of map) g.set(n, [...(g.get(n) ?? []), t]);
    return [...g.entries()].sort((a, b) => a[0] - b[0]);
  };
  const block = (name: string, selector: string, perHour: number) =>
    `  ${name} {\n    selector = ${q(selector)};\n    bucket {\n      burst = ${perHour};\n      rate = ${q(rate(perHour))};\n    }\n  }`;
  const mailboxSel = 'user.lower';
  // regexp returns [whole match, capture]; .last keeps the captured domain
  const domainSel = "user.lower.regexp('.*@(.*)').last";
  if (s.per_mailbox_per_hour > 0) {
    const excl = [...mailboxMap.keys()];
    blocks.push(block('kp_mailbox_default', excl.length ? `${mailboxSel}.not_in(${ids(excl)})` : mailboxSel, s.per_mailbox_per_hour));
  }
  for (const [n, targets] of group(mailboxMap)) if (n > 0) blocks.push(block(`kp_mailbox_${n}`, `${mailboxSel}.in(${ids(targets)})`, n));
  if (s.per_domain_per_hour > 0) {
    const excl = [...domainMap.keys()];
    blocks.push(block('kp_domain_default', excl.length ? `${domainSel}.not_in(${ids(excl)})` : domainSel, s.per_domain_per_hour));
  }
  for (const [n, targets] of group(domainMap)) if (n > 0) blocks.push(block(`kp_domain_${n}`, `${domainSel}.in(${ids(targets)})`, n));
  return [HEADER.trimEnd(), '# Batas pengiriman keluar per jam (hanya pengguna yang login SMTP).', blocks.length ? `rates {\n${blocks.join('\n')}\n}` : '# tidak ada batas yang aktif', ''].join('\n');
}

export function renderGreylist(): string {
  const s = mailopsSettings();
  return [HEADER.trimEnd(), `enabled = ${s.greylisting};`, 'expire = 1d;', 'timeout = 5min;', ''].join('\n');
}

export function renderActions(): string {
  const s = mailopsSettings();
  return [
    HEADER.trimEnd(),
    `reject = ${s.reject_score};`,
    `add_header = ${s.add_header_score};`,
    `greylist = ${s.greylisting ? s.greylist_score : 1000};`,
    '# rewrite_subject is not used: a score above reject makes rspamadm configtest fail (actions must be ordered), null disables it.',
    'rewrite_subject = null;',
    '',
  ].join('\n');
}

const symbolOf = (name: string) => `KP_RBL_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

export function renderRbl(): string {
  const rbls = mailopsSettings().rbls;
  const lines = [HEADER.trimEnd(), 'rbls {'];
  for (const r of rbls) {
    lines.push(
      `  kp_${r.name.replace(/[^a-z0-9_]/gi, '_')} {`,
      `    rbl = ${q(r.host)};`,
      `    symbol = ${q(symbolOf(r.name))};`,
      '    checks = ["from", "received"];',
      '    ipv6 = false;',
      `    enabled = ${r.enabled};`,
      '  }',
    );
  }
  lines.push('}', '');
  return lines.join('\n');
}

export function renderGroups(): string {
  const rbls = mailopsSettings().rbls.filter((r) => r.enabled);
  const lines = [HEADER.trimEnd()];
  if (rbls.length) {
    lines.push('group "kp_rbl" {', '  description = "Daftar blokir (RBL) yang dikelola Krevia Panel";', '  max_score = 12.0;', '  symbols {');
    for (const r of rbls) lines.push(`    ${q(symbolOf(r.name))} {`, `      weight = ${r.weight.toFixed(1)};`, `      description = ${q(`Pengirim terdaftar di ${r.host}`)};`, '    }');
    lines.push('  }', '}');
  }
  lines.push('');
  return lines.join('\n');
}

export function renderMilterHeaders(): string {
  return [
    HEADER.trimEnd(),
    'use = ["x-spam-status", "x-spam-level", "authentication-results"];',
    'extended_spam_headers = true;',
    'skip_local = false;',
    'skip_authenticated = true;',
    'authenticated_headers = ["authentication-results"];',
    '',
  ].join('\n');
}

export function rspamdFiles(): FileSpec[] {
  const f = (name: string, content: string): FileSpec => ({ path: `${RSPAMD_LOCAL}/${name}`, content, mode: 0o644 });
  return [
    f('settings.conf', renderSettingsConf()),
    f('dkim_signing.conf', renderDkimConf()),
    f('ratelimit.conf', renderRatelimit()),
    f('greylist.conf', renderGreylist()),
    f('actions.conf', renderActions()),
    f('rbl.conf', renderRbl()),
    f('groups.conf', renderGroups()),
    f('milter_headers.conf', renderMilterHeaders()),
  ];
}

export interface ApplyState { at: string | null; error: string | null; changed: string[] }
export const applyState: ApplyState = { at: null, error: null, changed: [] };

async function track<T>(fn: () => Promise<T>): Promise<T> {
  try {
    const r = await fn();
    applyState.at = new Date().toISOString();
    applyState.error = null;
    stateSet('last_apply', applyState.at);
    return r;
  } catch (e) {
    applyState.error = (e as Error).message;
    throw e;
  }
}

/** Write every Rspamd file, `rspamadm configtest`, reload. Restores all files on failure. */
export function rebuildRspamd(opts: { force?: boolean } = {}): Promise<string[]> {
  return serial(() =>
    track(async () => {
      const changed = await writeTransaction('Rspamd', rspamdFiles(), { validate: rspamdValidate, activate: rspamdReload, force: opts.force });
      applyState.changed = changed;
      return changed;
    }),
  );
}

/** Write the global Sieve script (before every personal script) and compile it with sievec. */
export function rebuildSieve(): Promise<string[]> {
  return serial(() =>
    track(async () => {
      await sys.mkdir(SIEVE_BEFORE_DIR, { mode: 0o755 });
      return writeTransaction('Sieve (pindahkan spam ke Junk)', [{ path: SIEVE_BEFORE_FILE, content: renderSieve(), mode: 0o644 }], {
        validate: async () => {
          await sys.exec(SIEVEC, [SIEVE_BEFORE_FILE], { timeoutMs: 30_000 });
        },
      });
    }),
  );
}

export async function rebuildAllSpam(): Promise<string[]> {
  const a = await rebuildRspamd();
  const b = await rebuildSieve();
  return [...a, ...b];
}
