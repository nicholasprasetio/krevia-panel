/**
 * Mail TLS: SNI configuration for Dovecot (2.4 syntax) and Postfix.
 *   /etc/dovecot/conf.d/99-krevia-sni.conf   default certificate (service "mail") + one local_name block per mail host
 *   /etc/postfix/krevia/sni_map              "host  privkey  fullchain" lines, compiled with `postmap -F hash:`
 * Both files are rendered from the certificates in the database, validated, and the services are reloaded.
 */
import { all, get, json } from '../../core/db.ts';
import { allowCommands, sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { sha256 } from '../../core/util.ts';
import { normalizeDomain } from '../../core/validators.ts';
import { listMailDomains } from '../email/service.ts';
import { DOVECOT_SNI_CONF, POSTFIX_SNI_DIR, POSTFIX_SNI_MAP, SSL_ROOT } from './settings.ts';

allowCommands(['doveconf', 'doveadm', 'postmap', 'postfix', 'postconf']);

const MAIL_PREFIX = /^(mail|smtp|imap|pop|pop3)\./;

/** Only plain, already-normalised host names may reach the Dovecot/Postfix files (no spaces, braces, newlines…).
 *  Names come from certificate SANs, which a customer controls for custom/self-signed certificates. */
export const isSafeHost = (n: string) => typeof n === 'string' && normalizeDomain(n) === n;

/** Which of a certificate's names are mail hosts of `domain`. */
export function mailHostsFor(domain: string, names: string[]): string[] {
  const out = new Set<string>();
  for (const raw of names) {
    const n = raw.toLowerCase();
    if (n.startsWith('*.')) {
      if (n.slice(2) === domain) out.add(`mail.${domain}`);
    } else if (n === domain || (MAIL_PREFIX.test(n) && n.endsWith(`.${domain}`))) out.add(n);
  }
  return [...out].filter(isSafeHost);
}

interface SniEntry {
  host: string;
  dir: string;
}

export function collectSniEntries(): { defaultDir: string | null; entries: SniEntry[]; fingerprints: string[] } {
  const mailSvc = get<{ id: number; names: string; fingerprint: string }>("SELECT id, names, fingerprint FROM ssl_certs WHERE service = 'mail'");
  const entries: SniEntry[] = [];
  const fingerprints: string[] = [];
  const seen = new Set<string>();
  if (mailSvc) {
    fingerprints.push(mailSvc.fingerprint);
    for (const h of json<string[]>(mailSvc.names, []).filter((n) => !n.startsWith('*.') && isSafeHost(n))) {
      seen.add(h);
      entries.push({ host: h, dir: `${SSL_ROOT}/_service/mail` });
    }
  }
  const panelSvc = get<{ id: number; names: string; fingerprint: string }>("SELECT id, names, fingerprint FROM ssl_certs WHERE service = 'panel'");
  if (panelSvc) {
    fingerprints.push(panelSvc.fingerprint);
    for (const h of json<string[]>(panelSvc.names, []).filter((n) => !n.startsWith('*.') && isSafeHost(n))) {
      if (seen.has(h)) continue;
      seen.add(h);
      entries.push({ host: h, dir: `${SSL_ROOT}/_service/panel` });
    }
  }
  const certs = all<{ account_id: number; name: string; names: string; fingerprint: string }>(
    `SELECT c.account_id, c.name, c.names, c.fingerprint FROM ssl_certs c JOIN accounts a ON a.id = c.account_id
     WHERE c.scope = 'domain' AND a.status != 'provisioning' ORDER BY c.name`,
  );
  const mailDomainsByAccount = new Map<number, Set<string>>();
  for (const c of certs) {
    let set = mailDomainsByAccount.get(c.account_id);
    if (!set) {
      const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', c.account_id);
      set = new Set(account ? listMailDomains(account).map((d) => d.toLowerCase()) : []);
      mailDomainsByAccount.set(c.account_id, set);
    }
    if (!set.has(c.name.toLowerCase()) || !isSafeHost(c.name)) continue;
    let used = false;
    for (const host of mailHostsFor(c.name.toLowerCase(), json<string[]>(c.names, []))) {
      if (seen.has(host)) continue;
      seen.add(host);
      used = true;
      entries.push({ host, dir: `${SSL_ROOT}/${c.name}` });
    }
    if (used) fingerprints.push(c.fingerprint);
  }
  return { defaultDir: mailSvc ? `${SSL_ROOT}/_service/mail` : null, entries, fingerprints };
}

export function renderSni(): { dovecot: string; postfix: string; hosts: number } {
  const { defaultDir, entries, fingerprints } = collectSniEntries();
  // Dovecot loads certificate files on reload and `postmap -F` embeds the file contents into sni_map.db, so a renewed
  // certificate must change the rendered text (and trigger validate + reload) even when the host list is unchanged.
  const signature = `# certificates: ${sha256(fingerprints.join(',')).slice(0, 16)}`;
  const dovecot = [
    '# Managed by Krevia Panel (modul SSL) — jangan diedit manual, perubahan akan ditimpa.',
    '# Dovecot 2.4: sertifikat bawaan + satu blok local_name per nama host surel.',
    signature,
  ];
  if (defaultDir) {
    dovecot.push(`ssl_server_cert_file = ${defaultDir}/fullchain.pem`, `ssl_server_key_file = ${defaultDir}/privkey.pem`);
  }
  for (const e of entries) {
    dovecot.push('', `local_name ${e.host} {`, `  ssl_server_cert_file = ${e.dir}/fullchain.pem`, `  ssl_server_key_file = ${e.dir}/privkey.pem`, '}');
  }
  const postfix = [
    '# Managed by Krevia Panel (modul SSL) — jangan diedit manual.',
    '# format: <nama host> <kunci privat> <sertifikat + rantai>; dikompilasi dengan: postmap -F hash:/etc/postfix/krevia/sni_map',
    signature,
    ...entries.map((e) => `${e.host} ${e.dir}/privkey.pem ${e.dir}/fullchain.pem`),
  ];
  return { dovecot: dovecot.join('\n') + '\n', postfix: postfix.join('\n') + '\n', hosts: entries.length };
}

let queue: Promise<unknown> = Promise.resolve();

/** Re-render both files; validate; reload. Rolls the files back when validation fails. Serialised. */
export function rebuildMailSni(): Promise<{ changed: boolean; hosts: number }> {
  const run = queue.then(doRebuild, doRebuild);
  queue = run.catch(() => undefined);
  return run;
}

async function restore(path: string, previous: string | null) {
  if (previous === null) {
    if (await sys.exists(path)) await sys.remove(path);
  } else await sys.writeFile(path, previous, { mode: 0o644 });
}

async function doRebuild(): Promise<{ changed: boolean; hosts: number }> {
  const { dovecot, postfix, hosts } = renderSni();
  const prevD = await sys.readFile(DOVECOT_SNI_CONF);
  const prevP = await sys.readFile(POSTFIX_SNI_MAP);
  const changedD = prevD !== dovecot;
  const changedP = prevP !== postfix;
  if (!changedD && !changedP) return { changed: false, hosts };

  if (changedD) {
    await sys.writeFile(DOVECOT_SNI_CONF, dovecot, { mode: 0o644, mkdir: true });
    const test = await sys.exec('doveconf', ['-n'], { allowFail: true, simulate: () => ({ stdout: 'ssl = required' }) });
    if (test.code !== 0) {
      await restore(DOVECOT_SNI_CONF, prevD);
      throw new Error(`doveconf -n: ${test.stderr.slice(0, 300)}`);
    }
  }
  if (changedP) {
    await sys.mkdir(POSTFIX_SNI_DIR, { mode: 0o750 }); // root:postfix, see email/common.ts MAP_DIR_MODE
    await sys.exec('chown', ['root:postfix', POSTFIX_SNI_DIR], { allowFail: true });
    await sys.writeFile(POSTFIX_SNI_MAP, postfix, { mode: 0o600, mkdir: true });
    const compiled = await sys.exec('postmap', ['-F', `hash:${POSTFIX_SNI_MAP}`], { allowFail: true });
    // the .db holds the private keys (embedded by -F)
    if (compiled.code === 0 && sys.isLinux) await sys.chmod(`${POSTFIX_SNI_MAP}.db`, 0o600).catch(() => undefined);
    const check = compiled.code === 0 ? await sys.exec('postfix', ['check'], { allowFail: true }) : compiled;
    if (check.code !== 0) {
      await restore(POSTFIX_SNI_MAP, prevP);
      if (prevP !== null) await sys.exec('postmap', ['-F', `hash:${POSTFIX_SNI_MAP}`], { allowFail: true });
      if (changedD) {
        await restore(DOVECOT_SNI_CONF, prevD);
      }
      throw new Error(`postfix: ${check.stderr.slice(0, 300)}`);
    }
  }
  if (changedD) await sys.service('dovecot', 'reload', { allowFail: true });
  if (changedP) await sys.service('postfix', 'reload', { allowFail: true });
  return { changed: true, hosts };
}
