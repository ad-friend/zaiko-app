import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const ts = require('typescript');
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/supabase' && /amazon-reconcile-(?:routes|sales-guard)\.test\.ts$/.test(process.argv[1] || '')) return { url: 'data:text/javascript,export%20const%20supabase%3D%7Bfrom%3A(...args)%3D%3EglobalThis.__fakeDb.from(...args)%7D', shortCircuit: true };
    if (specifier === 'next/server') specifier = 'next/server.js';
    if (specifier === 'server-only') return { url: 'data:text/javascript,export%20%7B%7D', shortCircuit: true };
    if (specifier.startsWith('@/')) specifier = pathToFileURL(path.resolve(specifier.slice(2))).href;
    if (specifier.startsWith('file:') || specifier.startsWith('.')) {
      const base = specifier.startsWith('file:') ? fileURLToPath(specifier) : fileURLToPath(new URL(specifier, context.parentURL));
      for (const suffix of ['', '.ts', '.tsx', '.js', '/index.ts']) if (existsSync(base + suffix) && /\.(ts|tsx)$/.test(base + suffix)) return { url: pathToFileURL(base + suffix).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (/\.tsx?$/.test(new URL(url).pathname)) return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText };
    return nextLoad(url, context);
  },
});