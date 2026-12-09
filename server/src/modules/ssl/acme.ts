/**
 * ACME plumbing: DNS readiness check, acme.sh invocation (webroot HTTP-01) and the sim-mode fake CA.
 *
 * Linux: `acme.sh --home /var/lib/krevia/acme.sh --issue --server <ca> -d <name> -w <webroot> ...` followed by
 *        `acme.sh --install-cert` into a staging dir; the panel then reads the files and installs them itself.
 * Sim:   the same acme.sh command is recorded in system_commands, then a certificate signed by a
 *        simulated CA is generated with node-forge and labelled `simulated`.
 */
import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { all } from '../../core/db.ts';
import { relativeName, zoneForHost, listRecords } from '../../core/dns.ts';
import { httpError, type Msg } from '../../core/http.ts';
import { allowCommands, sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { createCaCertificate, createLeafCertificate, generateRsaKeyPem, normalizePrivateKey, splitPem } from './certs.ts';
import {
  ACME_HOME,
  ACME_LOG,
  ACME_STAGE,
  PROVIDER_INFO,
  SIM_CA_DIR,
  acmeEmail,
  patchSslState,
  serverSettings,
  sslSettings,
  sslState,
  type SslSettings,
} from './settings.ts';

allowCommands(['acme.sh', 'nginx', 'openssl']);

// ------------------------------------------------------------------ DNS readiness

export interface DnsCheck {
  name: string;
  ok: boolean;
  /** why it failed: no_record | wrong_ip | lookup_failed */
  reason: 'ok' | 'no_record' | 'wrong_ip' | 'lookup_failed';
  addresses: string[];
  expected: string[];
  /** sim mode and no local zone: assumed to resolve */
  assumed?: boolean;
}

export function expectedAddresses(account?: Pick<AccountRow, 'ip_address'> | null): string[] {
  const s = serverSettings();
  const set = new Set<string>();
  for (const ip of [account?.ip_address, s.ip_address, s.ipv6_address]) if (ip && isIP(ip)) set.add(ip);
  for (const r of all<{ address: string }>('SELECT address FROM ip_addresses')) if (isIP(r.address)) set.add(r.address);
  return [...set];
}

function localLookup(name: string, depth = 0): string[] | null {
  const zone = zoneForHost(name);
  if (!zone || depth > 5) return null;
  const rel = relativeName(name, zone.name);
  const records = listRecords(zone.id);
  const pick = (label: string) => records.filter((r) => r.name === label);
  let rows = pick(rel);
  if (!rows.some((r) => ['A', 'AAAA', 'CNAME'].includes(r.type))) {
    const labels = rel.split('.');
    const candidates = labels.slice(1).map((_, i) => `*.${labels.slice(i + 1).join('.')}`).concat('*');
    const wildcard = rel === '@' ? [] : records.filter((r) => candidates.includes(r.name));
    if (wildcard.length) rows = wildcard;
  }
  const out: string[] = [];
  for (const r of rows) {
    if (r.type === 'A' || r.type === 'AAAA') out.push(r.content);
    else if (r.type === 'CNAME') {
      let target = r.content.replace(/\.$/, '').toLowerCase();
      if (!target.includes('.')) target = `${target}.${zone.name}`;
      out.push(...(localLookup(target, depth + 1) ?? []));
    }
  }
  return out;
}

async function remoteLookup(name: string): Promise<string[]> {
  const resolver = new Resolver({ timeout: 4000, tries: 2 });
  const found: string[] = [];
  for (const fn of [() => resolver.resolve4(name), () => resolver.resolve6(name)]) {
    try {
      found.push(...(await fn()));
    } catch (err: any) {
      if (err?.code && !['ENODATA', 'ENOTFOUND'].includes(err.code)) throw err;
    }
  }
  return found;
}

/** Do these host names resolve to this server? Linux: real DNS. Sim: the panel's own zones (assumed OK without a zone). */
export async function checkDns(names: string[], account?: Pick<AccountRow, 'ip_address'> | null): Promise<DnsCheck[]> {
  const expected = expectedAddresses(account);
  // names are looked up in parallel (Linux: each lookup may take a few seconds when a resolver is slow)
  return Promise.all(
    names.map(async (name): Promise<DnsCheck> => {
      if (name.startsWith('*.')) return { name, ok: false, reason: 'no_record', addresses: [], expected };
      let addresses: string[] = [];
      let assumed = false;
      try {
        if (sys.isSim) {
          const local = localLookup(name);
          if (local === null) {
            assumed = true;
            addresses = expected.slice(0, 1);
          } else addresses = local;
        } else addresses = await remoteLookup(name);
      } catch {
        return { name, ok: false, reason: 'lookup_failed', addresses: [], expected };
      }
      if (!addresses.length) return { name, ok: false, reason: 'no_record', addresses, expected };
      if (!addresses.some((a) => expected.includes(a))) return { name, ok: false, reason: 'wrong_ip', addresses, expected };
      return { name, ok: true, reason: 'ok', addresses, expected, ...(assumed ? { assumed } : {}) };
    }),
  );
}

export function dnsProblemMsg(c: DnsCheck): Msg {
  if (c.reason === 'wrong_ip') {
    return {
      id: `${c.name} mengarah ke ${c.addresses.join(', ')}, bukan ke server ini (${c.expected.join(', ') || 'IP server belum diatur'}).`,
      en: `${c.name} points to ${c.addresses.join(', ')}, not to this server (${c.expected.join(', ') || 'server IP not configured'}).`,
    };
  }
  if (c.reason === 'lookup_failed') {
    return { id: `Pencarian DNS untuk ${c.name} gagal. Coba lagi beberapa saat lagi.`, en: `The DNS lookup for ${c.name} failed. Try again shortly.` };
  }
  return { id: `${c.name} belum memiliki catatan DNS (A/AAAA) yang mengarah ke server ini.`, en: `${c.name} has no DNS record (A/AAAA) pointing to this server.` };
}

// ------------------------------------------------------------------ errors

export class AcmeError extends Error {
  msg: Msg;
  output: string;
  constructor(msg: Msg, output = '') {
    super(typeof msg === 'string' ? msg : msg.en);
    this.msg = msg;
    this.output = output;
  }
}

const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

export function explainAcme(raw: string): Msg {
  const o = raw.toLowerCase();
  if (/ratelimited|too many certificates|rate limit|too many failed/.test(o)) {
    return { id: 'Batas penerbitan sertifikat dari penyedia sudah tercapai. Coba lagi beberapa jam atau hari lagi.', en: 'The provider rate limit was reached. Try again in a few hours or days.' };
  }
  if (/\bcaa\b/.test(o)) {
    return { id: 'Catatan CAA di DNS melarang penyedia ini menerbitkan sertifikat. Tambahkan catatan CAA untuk letsencrypt.org (atau hapus CAA).', en: 'A CAA record in DNS forbids this provider from issuing. Add a CAA record for letsencrypt.org (or remove CAA).' };
  }
  if (/eab|external account/.test(o)) {
    return { id: 'Penyedia meminta kredensial EAB. Isi EAB Key ID dan HMAC di pengaturan AutoSSL.', en: 'The provider requires EAB credentials. Enter the EAB Key ID and HMAC in the AutoSSL settings.' };
  }
  if (/invalid contact|invalid email|contact email/.test(o)) {
    return { id: 'Alamat email akun ACME ditolak penyedia. Periksa email di pengaturan AutoSSL.', en: 'The ACME account e-mail was rejected. Check the e-mail in the AutoSSL settings.' };
  }
  if (/verify error|invalid status|unauthorized|invalid response|timeout during connect|connection refused|could not resolve|no valid ip|404|403|nxdomain|dns problem/.test(o)) {
    return {
      id: 'Penyedia gagal memverifikasi domain lewat HTTP. Pastikan DNS mengarah ke server ini, port 80 terbuka, dan tidak ada pengalihan yang menghalangi /.well-known/acme-challenge/.',
      en: 'The provider could not verify the domain over HTTP. Make sure DNS points to this server, port 80 is open and nothing blocks /.well-known/acme-challenge/.',
    };
  }
  return { id: 'Penerbitan sertifikat gagal. Lihat detail teknis pada riwayat penerbitan.', en: 'Certificate issuance failed. See the technical details in the issuance history.' };
}

// ------------------------------------------------------------------ sim CA

let simCaPromise: Promise<{ keyPem: string; certPem: string }> | null = null;

async function ensureSimCa(): Promise<{ keyPem: string; certPem: string }> {
  simCaPromise ??= (async () => {
    const keyFile = `${SIM_CA_DIR}/ca.key`;
    const certFile = `${SIM_CA_DIR}/ca.pem`;
    const [keyPem, certPem] = [await sys.readFile(keyFile), await sys.readFile(certFile)];
    if (keyPem && certPem) return { keyPem, certPem };
    const key = await generateRsaKeyPem(2048);
    const cert = createCaCertificate(key, 'Krevia Simulated CA (SIMULASI - tidak dipercaya browser)', 'Krevia Panel SIMULATED');
    await sys.mkdir(SIM_CA_DIR, { mode: 0o700 });
    await sys.writeFile(keyFile, key, { mode: 0o600 });
    await sys.writeFile(certFile, cert, { mode: 0o644 });
    return { keyPem: key, certPem: cert };
  })();
  try {
    return await simCaPromise;
  } catch (err) {
    simCaPromise = null;
    throw err;
  }
}

/** Sim mode: a certificate signed by the simulated CA (also used by the demo seed). */
export async function simulateIssue(names: string[], opts: { days?: number; backdateDays?: number } = {}): Promise<Omit<AcmeResult, 'output'>> {
  const ca = await ensureSimCa();
  const keyPem = await generateRsaKeyPem(2048);
  const certPem = createLeafCertificate({ keyPem, names, days: opts.days ?? 90, backdateDays: opts.backdateDays, ca });
  return { certPem, chainPems: [ca.certPem], keyPem, simulated: true };
}

// ------------------------------------------------------------------ acme.sh

export interface AcmeTarget {
  name: string;
  webroot: string;
}

export interface AcmeResult {
  certPem: string;
  chainPems: string[];
  /** unencrypted PKCS#8 PEM */
  keyPem: string;
  simulated: boolean;
  output: string;
}

const keylengthArg = (kt: SslSettings['key_type']) => (kt.startsWith('rsa-') ? kt.slice(4) : kt);

async function ensureRegistered(s: SslSettings, email: string, accountId: number | null) {
  if (s.provider !== 'zerossl') return; // Let's Encrypt registers itself on first use
  const tag = `${s.provider}:${email}`;
  const state = sslState();
  if (state.registered.includes(tag)) return;
  const args = ['--home', ACME_HOME, '--register-account', '--server', PROVIDER_INFO[s.provider].server, '-m', email, '--no-color'];
  if (s.zerossl_eab_kid && s.zerossl_eab_hmac) args.push('--eab-kid', s.zerossl_eab_kid, '--eab-hmac-key', s.zerossl_eab_hmac);
  const res = await sys.exec('acme.sh', args, { accountId, allowFail: true, sensitive: true, timeoutMs: 60_000 });
  if (res.code !== 0) {
    const out = stripAnsi(`${res.stdout}\n${res.stderr}`);
    throw new AcmeError(explainAcme(out), '');
  }
  patchSslState({ registered: [...state.registered, tag] });
}

/** Issue a certificate for `targets` (first = primary name) and return the PEM material. */
export async function acmeIssue(targets: AcmeTarget[], opts: { accountId?: number | null; stage: string }): Promise<AcmeResult> {
  if (!targets.length) throw httpError.badRequest({ id: 'Tidak ada nama domain untuk disertifikasi.', en: 'No domain names to certify.' });
  const s = sslSettings();
  const email = acmeEmail(s);
  const accountId = opts.accountId ?? null;
  if (!sys.isSim && !(await sys.which('acme.sh'))) {
    throw new AcmeError({ id: 'acme.sh belum terpasang di server. Hubungi administrator hosting.', en: 'acme.sh is not installed on the server. Contact the hosting administrator.' });
  }
  await ensureRegistered(s, email, accountId);

  const primary = targets[0].name;
  const args = [
    '--home', ACME_HOME,
    '--issue',
    '--server', PROVIDER_INFO[s.provider].server,
    '--accountemail', email,
    '--keylength', keylengthArg(s.key_type),
    '--force', '--no-color',
    '--log', ACME_LOG,
  ];
  for (const t of targets) args.push('-d', t.name, '-w', t.webroot);

  const res = await sys.exec('acme.sh', args, {
    accountId,
    allowFail: true,
    timeoutMs: 240_000,
    simulate: () => ({ stdout: `[Simulasi] ${primary}: verifikasi HTTP-01 berhasil.\n[Simulasi] Cert success.` }),
  });
  const output = stripAnsi(`${res.stdout}\n${res.stderr}`).trim();

  if (res.simulated) return { ...(await simulateIssue(targets.map((t) => t.name))), output };
  if (res.code !== 0) throw new AcmeError(explainAcme(output), output);

  const stage = `${ACME_STAGE}/${opts.stage}`;
  await sys.mkdir(stage, { mode: 0o700 });
  try {
    const install = ['--home', ACME_HOME, '--install-cert', '-d', primary, '--fullchain-file', `${stage}/fullchain.pem`, '--key-file', `${stage}/privkey.pem`, '--no-color'];
    if (s.key_type.startsWith('ec-')) install.push('--ecc');
    const inst = await sys.exec('acme.sh', install, { accountId, allowFail: true, timeoutMs: 60_000 });
    if (inst.code !== 0) throw new AcmeError(explainAcme(stripAnsi(`${inst.stdout}\n${inst.stderr}`)), stripAnsi(`${inst.stdout}\n${inst.stderr}`));
    const full = await sys.readFile(`${stage}/fullchain.pem`);
    const key = await sys.readFile(`${stage}/privkey.pem`);
    if (!full || !key) throw new AcmeError({ id: 'File sertifikat dari acme.sh tidak ditemukan.', en: 'The certificate files from acme.sh were not found.' }, output);
    const certs = splitPem(full);
    if (!certs.length) throw new AcmeError({ id: 'Sertifikat dari acme.sh tidak valid.', en: 'The certificate from acme.sh is invalid.' }, output);
    return { certPem: certs[0], chainPems: certs.slice(1), keyPem: normalizePrivateKey(key).pem, simulated: false, output };
  } finally {
    await sys.remove(stage, { recursive: true }).catch(() => undefined);
  }
}
