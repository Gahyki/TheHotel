import { fileURLToPath } from 'node:url';
import { defineConfig as ormConfig } from '@prisma/orm-postgres/config';

/** Absolute paths inside the installed package (the same from src/ and dist/). */
export const thehotelContractPath = fileURLToPath(
  new URL('../src/db/contract.prisma', import.meta.url),
);
export const thehotelMigrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));

/**
 * The `orm` section of a consumer's prisma.config.ts: TheHotel's contract and migrations are the
 * application's. Use with `definePrismaConfig({ orm: thehotelOrmConfig({ connection }) })`.
 */
export function thehotelOrmConfig(options: { connection?: string } = {}) {
  return ormConfig({
    contract: thehotelContractPath,
    db: options.connection === undefined ? {} : { connection: options.connection },
    migrations: { dir: thehotelMigrationsDir },
  });
}
