/**
 * Which configuration a CLI tool runs with on a server.
 *
 * The panel service gets /etc/krevia/krevia.env from systemd (EnvironmentFile). A CLI tool started by hand only gets it
 * through KP_ENV_FILE. Without it config.ts falls back to the simulation defaults (database in <app>/data), so
 * create-admin would report success while the panel still has no admin, and rerender-vhosts would render nothing.
 * The same happens when KP_ENV_FILE names a file that does not exist (a typo), so that is refused too.
 * Pure function, so the tests can import it; require-server-env.ts applies it.
 */
import { isAbsolute, relative } from 'node:path';

export const SERVER_ENV_FILE = '/etc/krevia/krevia.env';

export interface ServerEnvContext {
  /** existsSync, or a stand-in in the tests. */
  exists: (path: string) => boolean;
  /** The panel folder the tool belongs to (/opt/krevia-panel on a server): the `cd` of the printed command. */
  appRoot: string;
  /** Absolute path of the script that was started (process.argv[1]). */
  script?: string;
}

/** The command to run instead. Its script path must still be right after the `cd`, wherever the tool was started from. */
function runCommand({ appRoot, script }: ServerEnvContext): string {
  let file = 'server/src/cli/<tool>.ts';
  if (script) {
    const rel = relative(appRoot, script);
    // outside the panel folder (a check started from a source copy): keep the absolute path
    file = rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : script;
  }
  return `cd ${appRoot} && KP_ENV_FILE=${SERVER_ENV_FILE} node ${file} ...`.replaceAll('\\', '/');
}

/** Refusal message, or null when the run is fine: KP_ENV_FILE names an existing file, KP_MODE=sim on purpose, or not a server. */
export function serverEnvProblem(env: Record<string, string | undefined>, ctx: ServerEnvContext): string | null {
  const onServer = ctx.exists(SERVER_ENV_FILE);
  if (env.KP_ENV_FILE && !ctx.exists(env.KP_ENV_FILE)) {
    return (
      `Ditolak: KP_ENV_FILE menunjuk ke ${env.KP_ENV_FILE}, tetapi berkas itu tidak ada, sehingga perintah ini memakai database simulasi, bukan database panel.\n` +
      `Refused: KP_ENV_FILE points to ${env.KP_ENV_FILE}, but that file does not exist, so this command would use a simulation database instead of the panel's.` +
      (onServer ? `\nJalankan / run: ${runCommand(ctx)}` : '')
    );
  }
  if (!onServer || env.KP_ENV_FILE || env.KP_MODE === 'sim') return null;
  return (
    `Ditolak: server ini dikonfigurasi oleh ${SERVER_ENV_FILE}, tetapi KP_ENV_FILE tidak diisi, sehingga perintah ini memakai database simulasi, bukan database panel.\n` +
    `Refused: this server is configured by ${SERVER_ENV_FILE}, but KP_ENV_FILE is not set, so this command would use a simulation database instead of the panel's.\n` +
    `Jalankan / run: ${runCommand(ctx)}\n` +
    '(KP_MODE=sim menjalankan simulasi dengan sengaja / runs the simulation on purpose)'
  );
}
