/**
 * File access inside an account home that can never be abused through symlinks: in linux mode every read/write runs as
 * the account's own uid/gid (so a customer can only trick the panel into touching files they could touch anyway).
 * In sim mode the sandboxed sys.* functions are used directly.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { assertNotPlatformSsh } from '../../core/platform-ssh.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';

function abs(account: AccountRow, rel: string): string {
  if (!rel || rel.startsWith('/') || rel.includes('\0') || rel.split('/').includes('..')) throw new Error(`unsafe relative path: ${rel}`);
  return path.posix.join(account.home_dir, rel);
}

async function asUser(account: AccountRow) {
  const { uid, gid } = await sys.ids(account.username);
  return { uid, gid };
}

export async function readUserFile(account: AccountRow, rel: string): Promise<string | null> {
  const state = await readUserFileState(account, rel);
  return state.status === 'ok' ? state.text : null;
}

/**
 * Read a regular file inside the home. `missing` = no file. `error` = it exists (or is a symlink)
 * but could not be read: callers that edit the file must stop instead of treating that as empty.
 */
export async function readUserFileState(account: AccountRow, rel: string): Promise<{ status: 'ok' | 'missing' | 'error'; text: string }> {
  const file = abs(account, rel);
  if (sys.isSim) {
    const text = await sys.readFile(file);
    if (text !== null) return { status: 'ok', text };
    return (await sys.stat(file)) ? { status: 'error', text: '' } : { status: 'missing', text: '' };
  }
  const res = await sys.exec(
    'sh',
    ['-c', 'if [ -f "$1" ] && [ ! -L "$1" ]; then cat -- "$1"; elif [ -e "$1" ] || [ -L "$1" ]; then exit 5; else exit 4; fi', 'sh', file],
    { ...(await asUser(account)), accountId: account.id, allowFail: true, sensitive: true },
  );
  if (res.code === 0) return { status: 'ok', text: res.stdout };
  if (res.code === 4) return { status: 'missing', text: '' };
  return { status: 'error', text: '' };
}

/** Atomically write `rel` (temp file + rename) as the account user, creating its directory with `dirMode`. */
export async function writeUserFile(account: AccountRow, rel: string, content: string, opts: { mode?: number; dirMode?: number } = {}) {
  const file = abs(account, rel);
  assertNotPlatformSsh(file);
  const mode = opts.mode ?? 0o600;
  const dirMode = opts.dirMode ?? 0o700;
  if (sys.isSim) {
    await sys.mkdir(path.posix.dirname(file), { mode: dirMode, owner: account.username });
    await sys.writeFile(file, content, { mode, owner: account.username });
    return;
  }
  const script = 'set -e; umask 077; d="${1%/*}"; [ -d "$d" ] || mkdir -p -m "$3" -- "$d"; chmod "$3" -- "$d"; t="$1.kp-tmp.$$"; cat > "$t"; chmod "$2" -- "$t"; mv -f -- "$t" "$1"';
  await sys.exec('sh', ['-c', script, 'sh', file, mode.toString(8), dirMode.toString(8)], {
    ...(await asUser(account)),
    input: content,
    accountId: account.id,
    sensitive: true,
  });
}

/**
 * Append `content` to `rel`. An existing file is never truncated or replaced. When the file does not
 * already end in a newline, one is written first so `content` cannot stick to the last line.
 * A symlink is refused. The directory is mode `dirMode` (0700) and the file mode `mode` (0600).
 */
export async function appendUserFile(account: AccountRow, rel: string, content: string, opts: { mode?: number; dirMode?: number } = {}) {
  const file = abs(account, rel);
  assertNotPlatformSsh(file);
  const mode = opts.mode ?? 0o600;
  const dirMode = opts.dirMode ?? 0o700;
  const dir = path.posix.dirname(file);
  if (sys.isSim) {
    await sys.mkdir(dir, { mode: dirMode, owner: account.username });
    const existing = await sys.readFile(file);
    if (existing === null) {
      if (await sys.stat(file)) throw new Error(`Refusing to overwrite ${file}: it exists but could not be read`);
      await sys.writeFile(file, content, { mode, owner: account.username });
      return;
    }
    const sep = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    await sys.appendFile(file, sep + content);
    return;
  }
  // `: >` under noclobber only creates a missing file; `>>` is the only write to a file that already has bytes.
  const script = [
    'set -e',
    'umask 077',
    'file=$1',
    'mode=$2',
    'dirmode=$3',
    'd=${file%/*}',
    '[ -d "$d" ] || mkdir -p -m "$dirmode" -- "$d"',
    'chmod "$dirmode" -- "$d"',
    'if [ -L "$file" ]; then echo "refusing symlink" >&2; exit 5; fi',
    'if [ -e "$file" ] && [ ! -f "$file" ]; then echo "not a regular file" >&2; exit 5; fi',
    'if [ ! -e "$file" ]; then (set -C; : > "$file") || true; fi',
    'if [ -L "$file" ] || [ ! -f "$file" ]; then echo "refusing symlink" >&2; exit 5; fi',
    'if [ -s "$file" ]; then',
    '  nl=$(printf \'\\n\')',
    '  last=$(tail -c 1 -- "$file")',
    '  [ "$last" = "$nl" ] || printf \'\\n\' >> "$file"',
    'fi',
    'cat >> "$file"',
    'chmod "$mode" -- "$file"',
  ].join('\n');
  await sys.exec('sh', ['-c', script, 'sh', file, mode.toString(8), dirMode.toString(8)], {
    ...(await asUser(account)),
    input: content,
    accountId: account.id,
    sensitive: true,
  });
}

export async function removeUserFile(account: AccountRow, rel: string) {
  const file = abs(account, rel);
  assertNotPlatformSsh(file);
  if (sys.isSim) {
    await sys.remove(file);
    return;
  }
  await sys.exec('sh', ['-c', 'rm -f -- "$1"', 'sh', file], { ...(await asUser(account)), accountId: account.id, allowFail: true });
}

/** Largest file the binary-safe helpers below move through a pipe (base64 inflates by 4/3; exec buffers 64 MB). */
export const MAX_PIPE_BYTES = 40 * 1024 * 1024;

/** Account-relative path of an absolute path inside the home (throws when it is outside). */
export function relOf(account: AccountRow, absPath: string): string {
  if (!absPath.startsWith(account.home_dir + '/')) throw new Error(`path outside the home: ${absPath}`);
  return absPath.slice(account.home_dir.length + 1);
}

/** Read a regular file of the account as bytes, as the account user (linux). null = missing / not a regular file. */
export async function readUserFileBytes(account: AccountRow, rel: string): Promise<Buffer | null> {
  const file = abs(account, rel);
  if (sys.isSim) {
    const st = await sys.stat(file).catch(() => null);
    if (!st) return null;
    return fsp.readFile(sys.path(file)).catch(() => null);
  }
  const res = await sys.exec('sh', ['-c', 'if [ -f "$1" ] && [ ! -L "$1" ]; then base64 -- "$1"; else exit 4; fi', 'sh', file], {
    ...(await asUser(account)),
    accountId: account.id,
    allowFail: true,
    sensitive: true,
    timeoutMs: 120_000,
  });
  return res.code === 0 ? Buffer.from(res.stdout, 'base64') : null;
}

/**
 * Create `rel` with the given bytes as the account user, never replacing an existing entry.
 * Returns 'exists' when something is already there and 'nodir' when the parent folder is gone.
 */
export async function createUserFileBytes(account: AccountRow, rel: string, data: Buffer, mode = 0o644): Promise<'ok' | 'exists' | 'nodir'> {
  const file = abs(account, rel);
  if (sys.isSim) {
    if (!(await sys.exists(path.posix.dirname(file)))) return 'nodir';
    if (await sys.exists(file)) return 'exists';
    await sys.writeFile(file, data, { mode, owner: account.username });
    return 'ok';
  }
  const script = 'set -e; umask 077; d="${1%/*}"; [ -d "$d" ] || exit 5; if [ -e "$1" ] || [ -L "$1" ]; then exit 3; fi; t="$1.kp-tmp.$$"; base64 -d > "$t"; chmod "$2" -- "$t"; mv -n -- "$t" "$1"; [ ! -e "$t" ] || { rm -f -- "$t"; exit 3; }';
  const res = await sys.exec('sh', ['-c', script, 'sh', file, mode.toString(8)], {
    ...(await asUser(account)),
    input: data.toString('base64'),
    accountId: account.id,
    allowFail: true,
    sensitive: true,
    timeoutMs: 120_000,
  });
  if (res.code === 3) return 'exists';
  if (res.code === 5) return 'nodir';
  if (res.code !== 0) throw new Error(`restore failed: ${res.stderr.slice(0, 200)}`);
  return 'ok';
}
