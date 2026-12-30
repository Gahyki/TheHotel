import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Browser-safe dependencies the client entry may reach, including their subpaths.
const ALLOWED_PACKAGE = /^libphonenumber-js(\/|$)/;
// Statements at the start of a line: import/export ... from '...', bare import '...', import('...').
const STATIC =
  /^(?:import|export)(\s+type)?\s*(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?|\w+(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+\w+))?)\s*from\s*['"]([^'"]+)['"]|^import\s*['"]([^'"]+)['"]/gm;
const DYNAMIC = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

/** Every module a runtime import from `entry` reaches; `import type` and `export type` are erased. */
function runtimeGraph(entry: string): { files: string[]; packages: string[] } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const specifiers = [
      ...[...source.matchAll(STATIC)].filter((m) => !m[1]).map((m) => m[2] ?? m[3] ?? ''),
      ...[...source.matchAll(DYNAMIC)].map((m) => m[1] ?? ''),
    ];
    for (const specifier of specifiers) {
      if (specifier.startsWith('.')) visit(resolve(dirname(file), specifier));
      else packages.add(specifier);
    }
  };
  visit(entry);
  return {
    files: [...files].map((file) => relative(srcDir, file)).sort(),
    packages: [...packages].sort(),
  };
}

it('keeps the client entry free of database code, node: modules and drivers', () => {
  const { files, packages } = runtimeGraph(resolve(srcDir, 'client/index.ts'));
  expect(files).toContain('profiles/validation.ts');
  expect(files).toContain('i18n/i18n.ts');
  expect(files).toContain('i18n/catalog.ts');
  expect(files).toContain('core/money.ts');
  const forbidden = files.filter((file) =>
    /^(db|testing|http|admin|booking|inventory)\//.test(file),
  );
  expect(forbidden).toEqual([]);
  expect(files.filter((file) => file.endsWith('/store.ts') || file === 'core/client.ts')).toEqual(
    [],
  );
  expect(packages.filter((name) => !ALLOWED_PACKAGE.test(name))).toEqual([]);
});

it('sees the import forms the build keeps and skips the ones it erases', () => {
  expect(runtimeGraph(resolve(srcDir, 'core/client.ts')).packages).toContain('node:crypto');
  expect(runtimeGraph(resolve(srcDir, 'db/client.ts')).packages).toContain(
    '@prisma/orm-postgres/runtime',
  );
  const booking = runtimeGraph(resolve(srcDir, 'booking/types.ts'));
  expect(booking.files).toEqual(['booking/types.ts']);
});
