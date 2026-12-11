// Bundles the admin page (src/dungeon/admin/main.js) into public/admin.js. Runs before deploy ([build] in wrangler.toml).
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
await build({
    entryPoints: [path.join(here, '../../src/dungeon/admin/main.js')],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2020',
    outfile: path.join(here, '../public/admin.js'),
    logLevel: 'info'
});
