import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import type { Pool } from 'pg';
import type { Contract } from './contract.d.ts';
import contractJson from './contract.json' with { type: 'json' };

export type { Contract };

export const contract = contractFromJson<Contract>(contractJson);

export type HotelDbOptions =
  /** An empty or missing url is allowed at construction (e.g. during a framework build); the first query then fails. */
  | { url: string | undefined; poolMax?: number }
  /** A pool the consumer owns; `db.close()` leaves it open. */
  | { pg: Pool };

/** Create one per process and share it; never per request. Connects lazily on the first query. */
export function createHotelDb(options: HotelDbOptions) {
  if ('pg' in options) {
    return postgres({ contract, pg: options.pg });
  }
  const poolOptions = { max: options.poolMax ?? 10 };
  return options.url
    ? postgres({ contract, url: options.url, poolOptions })
    : postgres({ contract, poolOptions });
}

export type HotelDb = ReturnType<typeof createHotelDb>;
export type HotelTx = Parameters<Parameters<HotelDb['transaction']>[0]>[0];
/** Anything a query helper can run on: the client, or an open transaction. */
export type HotelQueryable = HotelDb | HotelTx;
