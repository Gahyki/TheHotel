import { expect, it } from 'vitest';
import type { IsoDate } from '../core/types.ts';
import { addDays } from '../dates/calendar.ts';
import { textOf } from '../db/json.ts';
import { getAvailability } from '../inventory/availability.ts';
import { createTestClock } from './clock.ts';
import { insertAmenities, insertPropertyContent } from './content.ts';
import {
  buildPropertyFixture,
  insertInventory,
  insertPropertyFixture,
  sameText,
} from './fixtures.ts';
import { expireHoldNow } from './holds.ts';
import { fixtureId } from './ids.ts';
import { describeDb } from './vitest.ts';

const d = (value: string) => value as IsoDate;

describeDb('site seeding helpers', (database) => {
  const first = buildPropertyFixture({
    n: 11,
    area: { code: 'north-bay', name: sameText('North Bay') },
  });
  const second = buildPropertyFixture({
    n: 12,
    area: { code: 'north-bay', name: sameText('Other') },
  });
  const [suite, twin] = first.roomTypes;

  it('shares one region and area between properties and keeps the first names', async () => {
    const { db } = database();
    await insertPropertyFixture(db, first);
    await insertPropertyFixture(db, second);
    expect(await db.orm.public.Region.all()).toEqual([
      { code: 'example-coast', name: sameText('Example Coast'), sortOrder: 0 },
    ]);
    const areas = await db.orm.public.Area.all();
    expect(areas.map((area) => [area.regionCode, area.code, textOf(area.name).en])).toEqual([
      ['example-coast', 'north-bay', 'North Bay'],
    ]);
    const property = await db.orm.public.Property.where({ id: first.property.id }).first();
    expect(property).toMatchObject({ checkInTime: '15:00', checkOutTime: '11:00' });
  });

  it('refuses a property whose area does not exist', async () => {
    const { db } = database();
    const orphan = buildPropertyFixture({ n: 13, slug: 'orphan' });
    await expect(
      db.orm.public.Property.create({ ...orphan.property, area: 'nowhere' }),
    ).rejects.toThrow();
  });

  it('inserts long inventory ranges for several room types in batches', async () => {
    const { db } = database();
    if (!suite || !twin) throw new Error('fixture shape');
    const from = d('2026-12-29');
    const inserted = await insertInventory(db, [
      { roomTypeId: suite.id, from, to: addDays(from, 540), total: 2 },
      { roomTypeId: twin.id, from, to: addDays(from, 540), total: 3, stopSell: true },
    ]);
    expect(inserted).toBe(1080);
    const [dk, tw] = await getAvailability(
      { db, clock: createTestClock() },
      {
        roomTypeIds: [suite.id, twin.id],
        stay: { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') },
      },
    );
    expect(dk?.nights.map((night) => night.available)).toEqual([2, 2]);
    expect(tw?.nights.every((night) => night.stopSell && night.total === 3)).toBe(true);
  });

  it('loads amenities, photos, reviews, nearby places and rate days for a property', async () => {
    const { db } = database();
    if (!suite) throw new Error('fixture shape');
    const amenity = (n: number, code: string) => ({
      id: fixtureId('amenity', n),
      code,
      icon: code,
      name: sameText(code),
    });
    expect(await insertAmenities(db, [amenity(1, 'kitchen'), amenity(2, 'washer')])).toBe(2);
    expect(await insertAmenities(db, [amenity(3, 'kitchen'), amenity(4, 'parking')])).toBe(1);
    const flex = first.ratePlans[0];
    if (!flex) throw new Error('fixture shape');
    await insertPropertyContent(db, {
      propertyId: first.property.id,
      amenityCodes: ['parking', 'kitchen'],
      roomTypeAmenityCodes: { [suite.id]: ['kitchen', 'washer'] },
      photos: [
        {
          id: fixtureId('photo', 1),
          src: '/photos/cover.jpg',
          width: 1600,
          height: 900,
          alt: sameText('Cover'),
        },
        {
          id: fixtureId('photo', 2),
          roomTypeId: suite.id,
          src: '/photos/dk.jpg',
          width: 1200,
          height: 800,
          alt: sameText('Suite'),
        },
      ],
      reviews: [
        {
          id: fixtureId('review', 1),
          source: 'sample',
          rating: 10,
          locale: 'zh-TW',
          body: '空間很大，廚房很方便。',
          authorDisplayName: 'Mei',
          publishedAt: new Date('2026-11-01T00:00:00Z'),
        },
      ],
      nearby: [
        {
          id: fixtureId('nearby', 1),
          code: 'north_beach',
          kind: 'beach',
          name: sameText('North Beach'),
          latitude: 10.3,
          longitude: 20.75,
          minutes: 9,
          mode: 'on_foot',
        },
      ],
      rateDays: [{ ratePlanId: flex.id, date: d('2028-02-29'), nightlyRate: 45_000 }],
    });
    const orm = db.orm.public;
    expect(await orm.PropertyAmenity.where({ propertyId: first.property.id }).all()).toHaveLength(
      2,
    );
    expect(await orm.RoomTypeAmenity.where({ roomTypeId: suite.id }).all()).toHaveLength(2);
    const photos = await orm.Photo.where({ propertyId: first.property.id })
      .orderBy((p) => p.sortOrder.asc())
      .all();
    expect(photos.map((photo) => [photo.sortOrder, photo.roomTypeId])).toEqual([
      [0, null],
      [1, suite.id],
    ]);
    expect(await orm.Review.where({ propertyId: first.property.id }).all()).toHaveLength(1);
    expect(await orm.NearbyPlace.where({ propertyId: first.property.id }).first()).toMatchObject({
      code: 'north_beach',
      minutes: 9,
      mode: 'on_foot',
      sortOrder: 0,
    });
    expect(await orm.RateDay.where({ ratePlanId: flex.id }).first()).toMatchObject({
      date: '2028-02-29',
      nightlyRate: 45_000,
    });
    await expect(
      insertPropertyContent(db, { propertyId: first.property.id, amenityCodes: ['sauna'] }),
    ).rejects.toThrow(/unknown amenity codes: sauna/);
  });

  it('refuses nearby places off the globe, without a travel time or with a bad kind', async () => {
    const { db } = database();
    const place = {
      propertyId: first.property.id,
      code: 'bad',
      kind: 'beach',
      name: sameText('Bad'),
      latitude: 10.5,
      longitude: 20.5,
      minutes: 5,
      mode: 'drive' as const,
    };
    for (const extra of [
      { latitude: 90.5 },
      { longitude: -180.5 },
      { minutes: 0 },
      { kind: 'Beach Front' },
    ]) {
      await expect(db.orm.public.NearbyPlace.create({ ...place, ...extra })).rejects.toThrow();
    }
  });

  it('expires a hold at once, so its rooms read as free before any sweep', async () => {
    const { db } = database();
    if (!suite) throw new Error('fixture shape');
    const ratePlan = first.ratePlans[0];
    if (!ratePlan) throw new Error('fixture shape');
    const clock = createTestClock();
    const stay = { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') };
    const later = new Date(clock.now().getTime() + 15 * 60_000);
    const hold = await db.orm.public.Hold.create({
      propertyId: first.property.id,
      roomTypeId: suite.id,
      ratePlanId: ratePlan.id,
      checkIn: stay.checkIn,
      checkOut: stay.checkOut,
      rooms: 2,
      adults: 2,
      children: 0,
      quotedTotal: 1_000,
      quotedCurrency: first.property.currency,
      policySnapshot: {},
      status: 'active',
      expiresAt: later,
    });
    for (const date of [stay.checkIn, d('2028-02-29')]) {
      const day = await db.orm.public.InventoryDay.where({
        roomTypeId: suite.id,
        date,
      }).first();
      if (!day) throw new Error('missing day');
      await db.orm.public.InventoryDay.where({ id: day.id }).updateFirst({ allocated: 2 });
      await db.orm.public.NightAllocation.create({
        inventoryDayId: day.id,
        holdId: hold.id,
        date,
        rooms: 2,
        expiresAt: later,
      });
    }
    const available = async () =>
      (await getAvailability({ db, clock }, { roomTypeIds: [suite.id], stay }))[0]?.availableRooms;
    expect(await available()).toBe(0);
    await expireHoldNow(db, hold.id, clock.now());
    expect(await available()).toBe(2);
    const rows = await db.orm.public.NightAllocation.where({ holdId: hold.id }).all();
    expect(rows.every((row) => row.expiresAt?.getTime() === clock.now().getTime())).toBe(true);
    expect(rows.every((row) => row.releasedAt === null)).toBe(true);
    await expect(expireHoldNow(db, fixtureId('hold', 999), clock.now())).rejects.toMatchObject({
      code: 'HOLD_NOT_FOUND',
    });
  });
});
