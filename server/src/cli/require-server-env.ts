/**
 * Imported first by every CLI tool in this folder, before anything loads config.ts (which already creates <app>/data
 * and a secret key there): refuses a run on a server without KP_ENV_FILE, or with one that names a missing file
 * (see server-env.ts).
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverEnvProblem } from './server-env.ts';

// server/src/cli -> the panel folder (/opt/krevia-panel on a server)
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const problem = serverEnvProblem(process.env, { exists: existsSync, appRoot, script: process.argv[1] });
if (problem) {
  console.error(problem);
  process.exit(1);
}
