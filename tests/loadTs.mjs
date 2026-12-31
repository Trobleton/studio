// Loads TypeScript sources from electron/ for tests without a build step: types
// are stripped with Node's built-in stripper and the files are written next to
// each other in a temp folder as ES modules, so relative imports keep working.
// (The package is "type": "commonjs", so Node cannot import the .ts directly.)
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, isBuiltin, stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

process.removeAllListeners('warning'); // stripTypeScriptTypes is flagged experimental

const require = createRequire(import.meta.url);

export async function loadElectronModules(names) {
  const dir = mkdtempSync(join(tmpdir(), 'kss-ts-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  for (const name of names) {
    const source = readFileSync(new URL(`../electron/${name}.ts`, import.meta.url), 'utf8');
    const js = stripTypeScriptTypes(source).replace(/(from\s+['"])(\.\/[^'"]+)(['"])/g, '$1$2.mjs$3');
    // npm packages cannot be found from the temp folder: point at the installed file.
    const linked = js.replace(/(from\s+['"])(?!node:|\.|file:)([@\w./-]+)(['"])/g, (match, before, id, after) =>
      isBuiltin(id) ? match : before + pathToFileURL(require.resolve(id)).href + after
    );
    writeFileSync(join(dir, `${name}.mjs`), linked);
  }
  const loaded = {};
  for (const name of names) loaded[name] = await import(pathToFileURL(join(dir, `${name}.mjs`)).href);
  return loaded;
}
