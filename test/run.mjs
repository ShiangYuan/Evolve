// Runs every test/*.test.mjs file: `npm test`.
import { readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { run } from './harness.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
for (const f of readdirSync(dir).filter(f => f.endsWith('.test.mjs')).sort()){
    await import(pathToFileURL(path.join(dir, f)).href);
}
process.exitCode = (await run()) > 0 ? 1 : 0;
