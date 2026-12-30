import type { HotelDeps } from '../core/deps.ts';
import { isHotelError } from '../core/errors.ts';
import { type TierPlace, tierAtLeast } from '../core/tiers.ts';
import type { LocalizedText, LocalTime, Occupancy, Stay } from '../core/types.ts';
import { getAvailability } from '../inventory/availability.ts';
import { type PlanWithPolicy, planPolicy } from '../inventory/hold-view.ts';
import { fitsOccupancy } from '../inventory/occupancy.ts';
import { quoteInputFrom } from '../pricing/load.ts';
import { quoteStay } from '../pricing/quote.ts';
import type { FeeRule, PriceQuote } from '../pricing/types.ts';
import type { RatePlanOffer, RoomOffer } from './types.ts';
import { compareText, tierView } from './views.ts';

export interface OfferRequest {
  properties: ReadonlyArray<{ id: string; checkInTime: string }>;
  stay: Stay;
  occupancy: Occupancy;
  minTier?: TierPlace;
}

/**
 * Live offers per property id: active room types that fit the occupancy (and minTier), with
 * occupancy.rooms rooms free on every night, each with its active rate plans quoted. Room types are
 * ordered top tier first; a room type without a quotable plan is left out. Plans, their rates for
 * the stay and the properties' fees are read once, then quoted in memory.
 */
export async function findOffers(
  deps: HotelDeps,
  request: OfferRequest,
): Promise<Map<string, RoomOffer[]>> {
  const offers = new Map<string, RoomOffer[]>();
  if (request.properties.length === 0) return offers;
  const { stay } = request;
  const checkInTimes = new Map(request.properties.map((p) => [p.id, p.checkInTime]));
  const propertyIds = [...checkInTimes.keys()];
  const roomTypes = (
    await deps.db.orm.public.RoomType.where((room) => room.propertyId.in(propertyIds))
      .where({ active: true })
      .include('tier')
      .include('ratePlans', (plans) =>
        plans
          .where({ active: true })
          .include('cancellationPolicy')
          .include('rateDays', (days) =>
            days
              .where((day) => day.date.gte(stay.checkIn))
              .where((day) => day.date.lt(stay.checkOut))
              .select('date', 'nightlyRateYen'),
          ),
      )
      .all()
  ).filter(
    (room) =>
      fitsOccupancy(room.maxGuests, request.occupancy) &&
      (request.minTier === undefined || tierAtLeast(room.tier, request.minTier)),
  );
  const availability = await getAvailability(deps, {
    roomTypeIds: roomTypes.map((room) => room.id),
    stay,
  });
  const free = new Map(availability.map((entry) => [entry.roomTypeId, entry.availableRooms]));
  // The rooms the stay could have had with nothing booked: the fewest any of its nights has.
  const capacity = new Map(
    availability.map((entry) => [
      entry.roomTypeId,
      Math.min(...entry.nights.map((night) => night.total)),
    ]),
  );
  const open = roomTypes.filter((room) => (free.get(room.id) ?? 0) >= request.occupancy.rooms);
  const pricing = new Map(
    (open.length === 0
      ? []
      : await deps.db.orm.public.Property.where((p) =>
          p.id.in([...new Set(open.map((room) => room.propertyId))]),
        )
          .select('id', 'consumptionTaxBasisPoints')
          .include('fees', (fees) =>
            fees
              .select('code', 'name', 'kind', 'amountYen', 'taxable')
              .orderBy((fee) => fee.code.asc()),
          )
          .all()
    ).map((property) => [property.id, property]),
  );
  for (const room of open) {
    const property = pricing.get(room.propertyId);
    if (!property) continue;
    const checkInTime = checkInTimes.get(room.propertyId) as LocalTime;
    const ratePlans = room.ratePlans
      .map((plan) => quotePlan(request, plan, property, checkInTime))
      .filter((offer): offer is RatePlanOffer => offer !== null)
      .sort((a, b) => a.quote.totalYen - b.quote.totalYen || compareText(a.code, b.code));
    if (ratePlans.length === 0) continue;
    const availableRooms = free.get(room.id) ?? 0;
    const list = offers.get(room.propertyId) ?? [];
    list.push({
      roomTypeId: room.id,
      code: room.code,
      name: room.name,
      tier: tierView(room.tier),
      maxGuests: room.maxGuests,
      availableRooms,
      scarce:
        availableRooms <= deps.settings.scarcityThreshold &&
        availableRooms < (capacity.get(room.id) ?? 0),
      ratePlans,
    });
    offers.set(room.propertyId, list);
  }
  for (const list of offers.values()) {
    list.sort((a, b) => a.tier.rank - b.tier.rank || compareText(a.code, b.code));
  }
  return offers;
}

interface PlanRow extends PlanWithPolicy {
  id: string;
  code: string;
  name: LocalizedText;
  nightlyRateYen: number;
  rateDays: ReadonlyArray<{ date: string; nightlyRateYen: number }>;
}

/**
 * Null when a night has no rate (RATE_NOT_AVAILABLE) or the stored cancellation rules break the
 * policy rules: that plan is not offered, and the other plans and properties still are.
 */
function quotePlan(
  request: OfferRequest,
  plan: PlanRow,
  property: { consumptionTaxBasisPoints: number; fees: readonly FeeRule[] },
  checkInTime: LocalTime,
): RatePlanOffer | null {
  const policy = planPolicy(plan, request.stay.checkIn, checkInTime);
  if (!policy) return null;
  let quote: PriceQuote;
  try {
    quote = quoteStay(quoteInputFrom(request, plan, property));
  } catch (error) {
    if (isHotelError(error) && error.code === 'RATE_NOT_AVAILABLE') return null;
    throw error;
  }
  return {
    ratePlanId: plan.id,
    code: plan.code,
    name: plan.name,
    refundable: plan.refundable,
    quote,
    policy,
  };
}
