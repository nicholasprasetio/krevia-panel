/**
 * devtools — safe emulated shell used in sim mode (web terminal, cron "run now", .kpanel.yml tasks).
 * It never starts a real process except read-only `git` sub-commands; every file operation goes through
 * the `sys` gateway (sandbox) and is confined to the account home (or `/` for the emulated root shell).
 */
import path from 'node:path';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { getSetting } from '../../core/settings.ts';
import { promises as fs } from 'node:fs';
import { assertSafeSimRepo, resolveInHome, simGitHardening } from './common.ts';

export interface ShellResult {
  out: string;
  code: number;
  /** the user asked to leave the shell */
  exit?: boolean;
}

const MAX_CAT = 256 * 1024;
const GLOB_CMDS = new Set(['ls', 'cat', 'cp', 'mv', 'rm']);
const GIT_READONLY = new Set(['status', 'log', 'branch', 'diff', 'show', 'remote', 'rev-parse', '--version', 'describe', 'tag']);

class ShellError extends Error {
  code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

/** Split a command line into segments on `;` and `&&` outside quotes (a pipe is reported as unsupported). */
function splitSegments(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      cur += c;
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      cur += c;
    } else if (c === ';') {
      out.push(cur);
      cur = '';
    } else if (c === '&' && line[i + 1] === '&') {
      out.push(cur);
      cur = '';
      i++;
    } else if (c === '|') {
      throw new ShellError('pipa (|) tidak didukung pada terminal simulasi.', 2);
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

export class SimShell {
  cwd: string;
  readonly base: string;
  readonly home: string;
  readonly user: string;
  readonly vars = new Map<string, string>();
  private readonly account: AccountRow | null;

  constructor(opts: { account?: AccountRow | null; root?: boolean } = {}) {
    this.account = opts.root ? null : (opts.account ?? null);
    this.user = this.account?.username ?? 'root';
    this.base = this.account ? this.account.home_dir : '/';
    this.home = this.account ? this.account.home_dir : '/root';
    this.cwd = this.home;
    this.vars.set('HOME', this.home);
    this.vars.set('USER', this.user);
    this.vars.set('SHELL', '/bin/bash');
    this.vars.set('PWD', this.cwd);
  }

  private get host() {
    return getSetting<{ hostname?: string }>('server', {}).hostname || 'server1.krevia.id';
  }

  banner(): string {
    return `Krevia Panel — terminal simulasi (mode demo). Ketik "help" untuk daftar perintah.\n`;
  }

  prompt(): string {
    const shown = this.cwd === this.home ? '~' : this.cwd.startsWith(`${this.home}/`) ? `~${this.cwd.slice(this.home.length)}` : this.cwd;
    return `${this.user}@${this.host.split('.')[0]}:${shown}${this.account ? '$' : '#'} `;
  }

  // ---------------------------------------------------------------- helpers
  /** Absolute server path (confined) of a user-typed path. */
  private async resolve(p: string): Promise<string> {
    let x = p === '~' ? this.home : p.startsWith('~/') ? `${this.home}/${p.slice(2)}` : p;
    if (!x.startsWith('/')) x = `${this.cwd}/${x}`;
    x = path.posix.normalize(x);
    if (x.length > 1 && x.endsWith('/')) x = x.slice(0, -1);
    const inside = this.base === '/' || x === this.base || x.startsWith(`${this.base}/`);
    if (!inside) throw new ShellError(`${p}: Izin ditolak (terminal simulasi dibatasi ke folder akun).`, 1);
    if (this.account) {
      try {
        await resolveInHome(this.account, path.posix.relative(this.base, x));
      } catch {
        throw new ShellError(`${p}: Izin ditolak (tautan simbolis keluar dari folder akun).`, 1);
      }
    }
    return x;
  }

  private expand(word: string, quoted: boolean): string {
    let w = word;
    if (!quoted && (w === '~' || w.startsWith('~/'))) w = this.home + w.slice(1);
    return w.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*)|(\?))/g, (_m, a, b, c) => (c ? '0' : (this.vars.get(a ?? b) ?? '')));
  }

  /** Tokenise one segment into words (quotes removed, variables expanded) and redirects. */
  private tokenise(seg: string): { words: string[]; redirect: { file: string; append: boolean } | null } {
    const words: string[] = [];
    let cur = '';
    let has = false;
    let i = 0;
    let redirect: { file: string; append: boolean } | null = null;
    let pendingRedirect: boolean | null = null; // append flag
    const flush = () => {
      if (!has) return;
      if (pendingRedirect !== null) {
        redirect = { file: cur, append: pendingRedirect };
        pendingRedirect = null;
      } else words.push(cur);
      cur = '';
      has = false;
    };
    while (i < seg.length) {
      const c = seg[i];
      if (c === "'") {
        const end = seg.indexOf("'", i + 1);
        if (end < 0) throw new ShellError('tanda kutip tidak ditutup.', 2);
        cur += seg.slice(i + 1, end);
        has = true;
        i = end + 1;
      } else if (c === '"') {
        let j = i + 1;
        let buf = '';
        while (j < seg.length && seg[j] !== '"') {
          if (seg[j] === '\\' && j + 1 < seg.length && '"\\$'.includes(seg[j + 1])) {
            buf += seg[j + 1];
            j += 2;
          } else buf += seg[j++];
        }
        if (j >= seg.length) throw new ShellError('tanda kutip tidak ditutup.', 2);
        cur += this.expand(buf, true);
        has = true;
        i = j + 1;
      } else if (c === '>') {
        flush();
        const append = seg[i + 1] === '>';
        pendingRedirect = append;
        i += append ? 2 : 1;
      } else if (/\s/.test(c)) {
        flush();
        i++;
      } else if (c === '\\' && i + 1 < seg.length) {
        cur += seg[i + 1];
        has = true;
        i += 2;
      } else {
        let j = i;
        while (j < seg.length && !/[\s'">\\]/.test(seg[j])) j++;
        cur += this.expand(seg.slice(i, j), false);
        has = true;
        i = j;
      }
    }
    flush();
    if (pendingRedirect !== null) throw new ShellError('nama file pengalihan (>) belum diisi.', 2);
    return { words, redirect };
  }

  // ---------------------------------------------------------------- run
  async run(line: string): Promise<ShellResult> {
    let out = '';
    let code = 0;
    let segments: string[];
    try {
      segments = splitSegments(line.replace(/\r?\n/g, ' '));
    } catch (e: any) {
      return { out: `bash: ${e.message}\n`, code: e.code ?? 2 };
    }
    for (const seg of segments) {
      try {
        const r = await this.runOne(seg);
        out += r.out;
        code = r.code;
        if (r.exit) return { out, code, exit: true };
      } catch (e: any) {
        out += `bash: ${e instanceof ShellError ? e.message : 'kesalahan tak terduga.'}\n`;
        code = e instanceof ShellError ? e.code : 1;
      }
      // `&&` and `;` are treated alike: a failing command only ends the chain when it was joined with &&
      if (code !== 0 && /&&/.test(line)) break;
    }
    return { out, code };
  }

  private async runOne(seg: string): Promise<ShellResult> {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(seg);
    if (m && !/\s/.test(m[2].trim().replace(/^["'].*["']$/, ''))) {
      this.vars.set(m[1], this.tokenise(m[2]).words[0] ?? '');
      return { out: '', code: 0 };
    }
    const { words, redirect } = this.tokenise(seg);
    if (!words.length) return { out: '', code: 0 };
    let [cmd, ...args] = words;
    if (cmd === 'export') {
      for (const a of args) {
        const e = /^([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$/.exec(a);
        if (e && e[2] !== undefined) this.vars.set(e[1], e[2]);
      }
      return { out: '', code: 0 };
    }
    const res = await this.command(cmd, args);
    if (redirect) {
      const target = await this.resolve(redirect.file);
      const prev = redirect.append ? ((await sys.readFile(target)) ?? '') : '';
      await sys.writeFile(target, prev + res.out, { mkdir: false });
      return { out: '', code: res.code };
    }
    return res;
  }

  private async command(cmd: string, args: string[]): Promise<ShellResult> {
    const flags = new Set<string>();
    let rest: string[] = [];
    for (const a of args) {
      if (/^-[A-Za-z]+$/.test(a) && !['echo', 'git', 'php', 'node', 'python3', 'ruby', 'npm', 'head', 'tail'].includes(cmd)) for (const ch of a.slice(1)) flags.add(ch);
      else rest.push(a);
    }
    if (GLOB_CMDS.has(cmd)) rest = await this.expandGlobs(rest);
    const ok = (out = ''): ShellResult => ({ out, code: 0 });
    switch (cmd) {
      case 'help':
        return ok(
          'Perintah yang tersedia di terminal simulasi:\n' +
            '  ls [-la] [folder]   cd [folder]   pwd   cat <file>   head/tail [-n N] <file>\n' +
            '  echo [teks] [> file]   mkdir [-p]   touch   rm [-rf]   cp [-r]   mv\n' +
            '  git status|log|branch   php -v   node -v   python3 -V   ruby -v   npm -v\n' +
            '  whoami   id   hostname   uname   date   env   export VAR=nilai   clear   exit\n' +
            'Catatan: ini hanya simulasi. Di server sungguhan Anda mendapat shell Linux penuh.\n',
        );
      case 'pwd':
        return ok(`${this.cwd}\n`);
      case 'whoami':
        return ok(`${this.user}\n`);
      case 'id':
        return ok(this.account ? `uid=${this.account.uid ?? 1001}(${this.user}) gid=${this.account.gid ?? 1001}(${this.user}) groups=${this.account.gid ?? 1001}(${this.user})\n` : 'uid=0(root) gid=0(root) groups=0(root)\n');
      case 'hostname':
        return ok(`${this.host}\n`);
      case 'uname':
        return ok(flags.has('a') ? `Linux ${this.host.split('.')[0]} 7.0.0-krevia #1 SMP x86_64 GNU/Linux\n` : 'Linux\n');
      case 'date':
        return ok(`${new Date().toString()}\n`);
      case 'clear':
        return ok('\x1b[2J\x1b[H');
      case 'exit':
      case 'logout':
        return { out: 'logout\n', code: 0, exit: true };
      case 'env':
      case 'printenv':
        return ok([...this.vars].map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
      case 'echo': {
        const noNl = args[0] === '-n';
        return ok(`${(noNl ? args.slice(1) : args).join(' ')}${noNl ? '' : '\n'}`);
      }
      case 'php':
        return args[0] === '-v' || args[0] === '--version' ? ok(`PHP ${this.account?.php_version ?? '8.5'}.1 (cli) (built: Nov 18 2026 10:12:03) (NTS)\nCopyright (c) The PHP Group\nZend Engine v4.5.1, Copyright (c) Zend Technologies\n`) : this.notAvailable(cmd);
      case 'node':
        return args[0] === '-v' || args[0] === '--version' ? ok('v22.22.1\n') : this.notAvailable(cmd);
      case 'npm':
        return args[0] === '-v' || args[0] === '--version' ? ok('10.9.4\n') : this.notAvailable(cmd);
      case 'python3':
      case 'python':
        return args[0] === '-V' || args[0] === '--version' ? ok('Python 3.14.3\n') : this.notAvailable(cmd);
      case 'ruby':
        return args[0] === '-v' || args[0] === '--version' ? ok('ruby 3.4.7 (2025-10-08 revision 7a5688e2a2) +PRISM [x86_64-linux]\n') : this.notAvailable(cmd);
      case 'git':
        return this.git(args);
      case 'cd': {
        const target = await this.resolve(rest[0] ?? '~');
        const st = await sys.stat(target);
        if (!st) throw new ShellError(`cd: ${rest[0]}: Tidak ada file atau folder tersebut`);
        if (!st.isDirectory()) throw new ShellError(`cd: ${rest[0]}: Bukan folder`);
        this.cwd = target;
        this.vars.set('PWD', target);
        return ok();
      }
      case 'ls':
        return this.ls(rest, flags);
      case 'cat': {
        if (!rest.length) throw new ShellError('cat: nama file belum diisi');
        let out = '';
        for (const f of rest) out += await this.readText(f);
        return ok(out);
      }
      case 'head':
      case 'tail': {
        let n = 10;
        const files: string[] = [];
        for (let i = 0; i < args.length; i++) {
          if (args[i] === '-n' && args[i + 1]) n = Math.max(1, Math.min(10000, Number(args[++i]) || 10));
          else if (/^-\d+$/.test(args[i])) n = Number(args[i].slice(1));
          else files.push(args[i]);
        }
        if (!files.length) throw new ShellError(`${cmd}: nama file belum diisi`);
        const text = (await this.readText(files[0])).split('\n');
        if (text[text.length - 1] === '') text.pop();
        return ok(`${(cmd === 'head' ? text.slice(0, n) : text.slice(-n)).join('\n')}\n`);
      }
      case 'mkdir': {
        for (const p of rest) {
          const t = await this.resolve(p);
          const exists = await sys.exists(t);
          if (exists && !flags.has('p')) throw new ShellError(`mkdir: tidak bisa membuat folder '${p}': Sudah ada`);
          await sys.mkdir(t);
        }
        return ok();
      }
      case 'touch': {
        for (const p of rest) {
          const t = await this.resolve(p);
          if (!(await sys.exists(t))) await sys.writeFile(t, '', { mkdir: false });
        }
        return ok();
      }
      case 'rm': {
        if (!rest.length) throw new ShellError('rm: operand belum diisi');
        for (const p of rest) {
          const t = await this.resolve(p);
          if (t === this.base || t === this.home) throw new ShellError(`rm: menghapus '${p}' tidak diizinkan`);
          const st = await sys.stat(t);
          if (!st) {
            if (!flags.has('f')) throw new ShellError(`rm: tidak bisa menghapus '${p}': Tidak ada file atau folder tersebut`);
            continue;
          }
          if (st.isDirectory() && !(flags.has('r') || flags.has('R'))) throw new ShellError(`rm: tidak bisa menghapus '${p}': Ini adalah folder (pakai -r)`);
          await sys.remove(t, { recursive: st.isDirectory() });
        }
        return ok();
      }
      case 'cp':
      case 'mv': {
        if (rest.length < 2) throw new ShellError(`${cmd}: operand kurang (sumber dan tujuan)`);
        const dest = await this.resolve(rest[rest.length - 1]);
        const destStat = await sys.stat(dest);
        for (const s of rest.slice(0, -1)) {
          const src = await this.resolve(s);
          const st = await sys.stat(src);
          if (!st) throw new ShellError(`${cmd}: tidak bisa memeriksa '${s}': Tidak ada file atau folder tersebut`);
          const target = destStat?.isDirectory() ? path.posix.join(dest, path.posix.basename(src)) : dest;
          if (cmd === 'mv') await sys.rename(src, target);
          else if (st.isDirectory()) {
            if (!(flags.has('r') || flags.has('R') || flags.has('a'))) throw new ShellError(`cp: '${s}' adalah folder (pakai -r)`);
            await this.copyTree(src, target);
          } else await sys.copyFile(src, target);
        }
        return ok();
      }
      default:
        return { out: `bash: ${cmd}: perintah tidak ditemukan (terminal simulasi — ketik "help")\n`, code: 127 };
    }
  }

  /** Expand * and ? in the last path segment (enough for `cp -R public/* $DEPLOYPATH`). */
  private async expandGlobs(words: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const w of words) {
      if (!/[*?]/.test(w)) {
        out.push(w);
        continue;
      }
      const dir = w.includes('/') ? w.slice(0, w.lastIndexOf('/')) || '/' : '.';
      const pattern = w.slice(w.lastIndexOf('/') + 1);
      if (/[*?]/.test(dir)) {
        out.push(w);
        continue;
      }
      const source = pattern
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.');
      const re = new RegExp(`^${source}$`);
      let names: string[] = [];
      try {
        names = await sys.readDir(await this.resolve(dir));
      } catch {
        /* keep the word as typed */
      }
      const hits = names.filter((n) => re.test(n) && (!n.startsWith('.') || pattern.startsWith('.'))).sort();
      if (hits.length) out.push(...hits.map((n) => (dir === '.' && !w.startsWith('./') ? n : `${dir === '/' ? '' : dir}/${n}`)));
      else out.push(w);
    }
    return out;
  }

  private notAvailable(cmd: string): ShellResult {
    return { out: `${cmd}: hanya versi yang tersedia di terminal simulasi (gunakan -v).\n`, code: 1 };
  }

  private async readText(file: string): Promise<string> {
    const t = await this.resolve(file);
    const st = await sys.stat(t);
    if (!st) throw new ShellError(`${file}: Tidak ada file atau folder tersebut`);
    if (st.isDirectory()) throw new ShellError(`${file}: Ini adalah folder`);
    if (st.size > MAX_CAT) throw new ShellError(`${file}: File terlalu besar untuk ditampilkan di terminal simulasi`);
    return (await sys.readFile(t)) ?? '';
  }

  async copyTree(src: string, dest: string) {
    await sys.mkdir(dest);
    for (const name of await sys.readDir(src)) {
      const s = path.posix.join(src, name);
      const d = path.posix.join(dest, name);
      // never follow symlinks while copying a tree (a link could point outside the home)
      const ls = await fs.lstat(sys.path(s)).catch(() => null);
      if (!ls || ls.isSymbolicLink()) continue;
      if (ls.isDirectory()) await this.copyTree(s, d);
      else if (ls.isFile()) await sys.copyFile(s, d);
    }
  }

  private async ls(rest: string[], flags: Set<string>): Promise<ShellResult> {
    const targets = rest.length ? rest : ['.'];
    let out = '';
    for (const p of targets) {
      const t = await this.resolve(p);
      const st = await sys.stat(t);
      if (!st) throw new ShellError(`ls: tidak bisa membuka '${p}': Tidak ada file atau folder tersebut`);
      let names = st.isDirectory() ? (await sys.readDir(t)).sort((a, b) => a.localeCompare(b)) : [path.posix.basename(t)];
      if (!flags.has('a')) names = names.filter((n) => !n.startsWith('.'));
      if (targets.length > 1) out += `${p}:\n`;
      if (flags.has('l')) {
        for (const n of names) {
          const s = await sys.stat(st.isDirectory() ? path.posix.join(t, n) : t);
          if (!s) continue;
          const d = s.isDirectory();
          const mode = (s.mode & 0o777).toString(8).padStart(3, '0');
          const perm = [...mode].map((x) => ['---', '--x', '-w-', '-wx', 'r--', 'r-x', 'rw-', 'rwx'][Number(x)]).join('');
          const when = s.mtime.toISOString().slice(0, 16).replace('T', ' ');
          out += `${d ? 'd' : '-'}${perm} 1 ${this.user} ${this.user} ${String(d ? 4096 : s.size).padStart(8)} ${when} ${n}${d ? '/' : ''}\n`;
        }
      } else {
        const decorated: string[] = [];
        for (const n of names) {
          const s = st.isDirectory() ? await sys.stat(path.posix.join(t, n)) : st;
          decorated.push(s?.isDirectory() ? `${n}/` : n);
        }
        out += decorated.length ? `${decorated.join('  ')}\n` : '';
      }
      if (targets.length > 1) out += '\n';
    }
    return { out, code: 0 };
  }

  private async git(args: string[]): Promise<ShellResult> {
    const sub = args[0] ?? '';
    if (!GIT_READONLY.has(sub)) {
      return { out: `git: subperintah "${sub}" tidak tersedia di terminal simulasi (hanya: ${[...GIT_READONLY].filter((s) => !s.startsWith('-')).join(', ')}).\n`, code: 1 };
    }
    if (args.some((a) => /^--(output|exec-path|upload-pack|receive-pack|ext-diff|open-files-in-pager|git-dir|work-tree)/.test(a) || a === '-c' || a === '-C')) {
      return { out: 'git: opsi tidak diizinkan di terminal simulasi.\n', code: 1 };
    }
    if (['branch', 'remote', 'tag'].includes(sub) && args.slice(1).some((a) => !['-a', '-r', '-v', '-vv', '-l', '--list', '--all', '--show-current'].includes(a))) {
      return { out: `git ${sub}: di terminal simulasi hanya bisa untuk melihat daftar.\n`, code: 1 };
    }
    if (args.some((a) => a.startsWith('--config-env') || a.startsWith('--textconv') || a.startsWith('--ext-diff') || a.startsWith('-O'))) {
      return { out: 'git: opsi tidak diizinkan di terminal simulasi.\n', code: 1 };
    }
    try {
      await assertSafeSimRepo(this.cwd, this.base);
    } catch {
      return { out: 'git: konfigurasi repositori ini memuat pengaturan yang menjalankan program dan ditolak di terminal simulasi.\n', code: 1 };
    }
    const hard = await simGitHardening(this.base);
    const extra = ['log', 'show', 'diff'].includes(sub) ? ['--no-textconv', '--no-ext-diff'] : [];
    const r = await sys.runLocal('git', [...hard.args, '--no-pager', sub, ...extra, ...args.slice(1)], { cwd: this.cwd, allowFail: true, timeoutMs: 15_000, env: hard.env });
    return { out: `${r.stdout}${r.stderr}`.replace(/\r\n/g, '\n'), code: r.code };
  }
}
