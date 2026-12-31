// Every entry point in package.json resolves to a source barrel whose runtime exports are defined.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  thehotelContractPath,
  thehotelMigrationsDir,
  thehotelOrmConfig,
} from '../prisma-config.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as {
  exports: Record<string, { default: string } | string>;
};

const entries = Object.entries(manifest.exports)
  .filter(([name]) => name !== './package.json')
  .map(([name, target]) => {
    const built = typeof target === 'string' ? target : target.default;
    return { name, source: built.replace(/^\.\/dist\//, '../').replace(/\.js$/, '.ts') };
  });

describe('package entry points', () => {
  it.each(entries)('$name loads and exports only defined values', async ({ source }) => {
    const module = (await import(source)) as Record<string, unknown>;
    const names = Object.keys(module);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => module[name] === undefined)).toEqual([]);
  });

  it('points the consumer prisma config at the shipped contract and migrations', () => {
    expect(readFileSync(thehotelContractPath, 'utf8')).toContain('model Booking');
    const migrations = `${thehotelMigrationsDir}/app`;
    const [first] = readdirSync(migrations).sort();
    const initial = JSON.parse(readFileSync(`${migrations}/${first}/migration.json`, 'utf8'));
    expect(initial).toMatchObject({ from: null });
    expect(
      thehotelOrmConfig({ connection: 'postgresql://user:password@127.0.0.1/db' }),
    ).toBeDefined();
  });
});
