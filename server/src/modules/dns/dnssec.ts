/**
 * DNSSEC helpers. BIND signs the zone itself (`dnssec-policy` + inline-signing); the panel only
 * reads the published DNSKEY records and derives the DS records the customer enters at the registrar.
 * Everything is computed in Node (RFC 4034 key tag + RFC 4509/6605 digests), so no extra tool is needed.
 */
import { createHash } from 'node:crypto';
import { sys, allowCommands } from '../../core/system.ts';
import type { ZoneRow } from '../../core/types.ts';

allowCommands(['dig']);

export interface DnskeyInfo {
  flags: number;
  protocol: number;
  algorithm: number;
  public_key: string;
  key_tag: number;
  role: 'KSK' | 'ZSK' | 'CSK';
}

export interface DsInfo {
  key_tag: number;
  algorithm: number;
  algorithm_name: string;
  digest_type: number;
  digest_type_name: string;
  digest: string;
  record: string;
}

export const ALGORITHMS: Record<number, string> = {
  5: 'RSASHA1',
  7: 'NSEC3RSASHA1',
  8: 'RSASHA256',
  10: 'RSASHA512',
  13: 'ECDSAP256SHA256',
  14: 'ECDSAP384SHA384',
  15: 'ED25519',
  16: 'ED448',
};

function ownerWire(name: string): Buffer {
  const parts: Buffer[] = [];
  for (const label of name.replace(/\.$/, '').toLowerCase().split('.')) {
    const b = Buffer.from(label, 'ascii');
    parts.push(Buffer.from([b.length]), b);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function rdataOf(k: Pick<DnskeyInfo, 'flags' | 'protocol' | 'algorithm' | 'public_key'>): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt16BE(k.flags, 0);
  head[2] = k.protocol;
  head[3] = k.algorithm;
  return Buffer.concat([head, Buffer.from(k.public_key, 'base64')]);
}

/** RFC 4034 appendix B key tag. */
export function keyTag(k: Pick<DnskeyInfo, 'flags' | 'protocol' | 'algorithm' | 'public_key'>): number {
  const rd = rdataOf(k);
  let ac = 0;
  for (let i = 0; i < rd.length; i++) ac += i & 1 ? rd[i] : rd[i] << 8;
  ac += (ac >> 16) & 0xffff;
  return ac & 0xffff;
}

export function makeKey(flags: number, algorithm: number, publicKey: string): DnskeyInfo {
  const base = { flags, protocol: 3, algorithm, public_key: publicKey };
  return { ...base, key_tag: keyTag(base), role: flags & 1 ? (flags === 257 ? 'KSK' : 'CSK') : 'ZSK' };
}

/** DS records (SHA-256 and SHA-384) for every key-signing key. */
export function dsRecords(zone: string, keys: DnskeyInfo[]): DsInfo[] {
  const out: DsInfo[] = [];
  for (const k of keys.filter((x) => x.flags & 1)) {
    for (const [type, hash, name] of [[2, 'sha256', 'SHA-256'], [4, 'sha384', 'SHA-384']] as const) {
      const digest = createHash(hash).update(Buffer.concat([ownerWire(zone), rdataOf(k)])).digest('hex').toUpperCase();
      out.push({
        key_tag: k.key_tag,
        algorithm: k.algorithm,
        algorithm_name: ALGORITHMS[k.algorithm] ?? `ALG${k.algorithm}`,
        digest_type: type,
        digest_type_name: name,
        digest,
        record: `${zone}. IN DS ${k.key_tag} ${k.algorithm} ${type} ${digest}`,
      });
    }
  }
  return out;
}

/** Parse `dig +noall +answer DNSKEY` output. */
export function parseDnskeyAnswer(output: string): DnskeyInfo[] {
  const keys: DnskeyInfo[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = /\sIN\s+DNSKEY\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/i.exec(line);
    if (!m) continue;
    const key = makeKey(Number(m[1]), Number(m[3]), m[4].replace(/\s+/g, ''));
    keys.push({ ...key, protocol: Number(m[2]) });
  }
  return keys;
}

/** Deterministic fake ECDSA P-256 key, used in sim mode so the UI can show a believable DS record. */
function simulatedKeys(zone: string): DnskeyInfo[] {
  const seed = createHash('sha512').update(`krevia-sim-dnssec:${zone}`).digest();
  return [makeKey(257, 13, seed.subarray(0, 64).toString('base64'))];
}

/** Keys currently published by the local BIND for `zone` (empty while BIND is still generating them). */
export async function publishedKeys(zone: ZoneRow): Promise<DnskeyInfo[]> {
  const res = await sys.exec('dig', ['@127.0.0.1', '+noall', '+answer', '+time=3', '+tries=1', zone.name, 'DNSKEY'], {
    allowFail: true,
    accountId: zone.account_id,
    simulate: () => {
      const k = simulatedKeys(zone.name)[0];
      return { stdout: `${zone.name}.\t3600\tIN\tDNSKEY\t${k.flags} ${k.protocol} ${k.algorithm} ${k.public_key}\n` };
    },
  });
  return res.code === 0 ? parseDnskeyAnswer(res.stdout) : [];
}

export interface DnssecStatus {
  enabled: boolean;
  /** off | pending (BIND is generating keys) | active | unsigning (policy "insecure": remove DS at the registrar first) */
  state: 'off' | 'pending' | 'active' | 'unsigning';
  keys: DnskeyInfo[];
  ds: DsInfo[];
}

export async function dnssecStatus(zone: ZoneRow, state: string | null | undefined): Promise<DnssecStatus> {
  if (zone.dnssec) {
    const keys = await publishedKeys(zone);
    return { enabled: true, state: keys.length ? 'active' : 'pending', keys, ds: dsRecords(zone.name, keys) };
  }
  return { enabled: false, state: state === 'unsigning' ? 'unsigning' : 'off', keys: [], ds: [] };
}

/** `dig +short DS` at a public resolver: is a DS published at the parent for this zone? */
export async function parentDsTags(zone: ZoneRow): Promise<number[]> {
  const res = await sys.exec('dig', ['+short', '+time=3', '+tries=1', '@1.1.1.1', zone.name, 'DS'], {
    allowFail: true,
    accountId: zone.account_id,
    simulate: () => ({ stdout: dsRecords(zone.name, simulatedKeys(zone.name)).filter((d) => d.digest_type === 2).map((d) => `${d.key_tag} ${d.algorithm} ${d.digest_type} ${d.digest}`).join('\n') }),
  });
  if (res.code !== 0) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((l) => Number(l.trim().split(/\s+/)[0]))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** Extra status text from BIND (`rndc dnssec -status`), empty in sim mode. */
export async function bindDnssecStatus(zone: ZoneRow): Promise<string> {
  const res = await sys.exec('rndc', ['dnssec', '-status', zone.name], {
    allowFail: true,
    accountId: zone.account_id,
    simulate: () => ({ stdout: `dnssec-policy: default\ncurrent time: simulated\n` }),
  });
  return (res.stdout || res.stderr).trim();
}
