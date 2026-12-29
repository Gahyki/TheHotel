import { expect, it } from 'vitest';
import type { IsoDate } from '../core/types.ts';
import {
  buildPropertyFixture,
  insertInventory,
  insertPropertyFixture,
  sameText,
} from '../testing/fixtures.ts';
import { fixtureId } from '../testing/ids.ts';
import { describeDb } from '../testing/vitest.ts';

const d = (value: string) => value as IsoDate;

describeDb('database constraints', (database) => {
  const fixture = buildPropertyFixture({ n: 1 });
  const [doubleKing, twin] = fixture.roomTypes;

  it('loads a fixture whose top tier is Double King', async () => {
    const { db } = database();
    await insertPropertyFixture(db, fixture);
    const tiers = await db.orm.public.RoomTier.where({ propertyId: fixture.property.id })
      .orderBy((t) => t.rank.asc())
      .all();
    expect(tiers.map((t) => [t.rank, t.kind])).toEqual([
      [0, 'double_king'],
      [1, 'standard'],
    ]);
  });

  it('refuses a Double King tier below the top and a second top tier', async () => {
    const { db } = database();
    const propertyId = fixture.property.id;
    await expect(
      db.orm.public.RoomTier.create({
        id: fixtureId('tier', 9001),
        propertyId,
        kind: 'double_king',
        rank: 2,
        code: 'second_dk',
        name: sameText('Second'),
      }),
    ).rejects.toThrow();
    await expect(
      db.orm.public.RoomTier.create({
        id: fixtureId('tier', 9002),
        propertyId,
        kind: 'standard',
        rank: 0,
        code: 'usurper',
        name: sameText('Usurper'),
      }),
    ).rejects.toThrow();
  });

  it('refuses a Double King room without two king beds', async () => {
    const { db } = database();
    await expect(
      db.orm.public.RoomType.create({
        id: fixtureId('roomType', 9001),
        propertyId: fixture.property.id,
        tierId: fixture.tiers[0]?.id ?? '',
        tierKind: 'double_king',
        code: 'one_king',
        name: sameText('One king'),
        description: sameText('One king'),
        maxGuests: 2,
        sizeSqm: 30,
        kingBeds: 1,
      }),
    ).rejects.toThrow();
  });

  it('makes allocating past the total impossible', async () => {
    const { db } = database();
    if (!twin || !doubleKing) throw new Error('fixture shape');
    await insertInventory(db, {
      roomTypeId: twin.id,
      from: d('2028-02-28'),
      to: d('2028-03-01'),
      total: 1,
    });
    const day = await db.orm.public.InventoryDay.where({
      roomTypeId: twin.id,
      date: '2028-02-29',
    }).first();
    if (!day) throw new Error('missing inventory day');
    await db.orm.public.InventoryDay.where({ id: day.id }).updateFirst({ allocated: 1 });
    await expect(
      db.orm.public.InventoryDay.where({ id: day.id }).updateFirst({ allocated: 2 }),
    ).rejects.toThrow();
    await expect(
      db.orm.public.InventoryDay.where({ id: day.id }).updateFirst({ total: 0 }),
    ).rejects.toThrow();
  });
});
