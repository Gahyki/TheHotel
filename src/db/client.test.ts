import { expect, it } from 'vitest';
import { createHotelDb } from './client.ts';

it('builds a client without a database URL and fails only when used', async () => {
  const db = createHotelDb({ url: undefined });
  await expect(db.orm.public.Property.first()).rejects.toThrow();
  await db.close();
});
