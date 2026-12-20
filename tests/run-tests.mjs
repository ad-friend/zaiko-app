import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const hooks = fileURLToPath(new URL('./test-hooks.mjs', import.meta.url));
function files(dir) { return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name)) : /\.test\.(?:ts|mjs|js)$/.test(e.name) ? [path.join(dir, e.name)] : []); }
const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--import', pathToFileURL(hooks).href, '--test-concurrency=1', '--test', ...files('lib'), ...files('tests')], { stdio: 'inherit', env: { ...process.env, NO_COLOR: '1' } });
process.exit(result.status ?? 1);