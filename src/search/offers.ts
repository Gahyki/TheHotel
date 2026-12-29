import { buildPolicySnapshot } from '../cancellation/policy.ts';
import type { HotelDeps } from '../core/deps.ts';
import { isHotelError } from '../core/errors.ts';
import { tierKindAtLeast } from '../core/tiers.ts';
import type { CancellationRule, LocalizedText, Occupancy, Stay, TierKind } from '../core/types.ts';
import { getAvailability } from '../inventory/availability.ts';
import { quoteRatePlan } from '../pricing/load.ts';
import { fitsOccupancy } from './occupancy.ts';
import type { RatePlanOffer, RoomOffer } from './types.ts';
import { compareText, tierView } from './views.ts';

export interface OfferRequest {
  properties: ReadonlyArray<{ id: string; checkInTime: string }>;
  stay: Stay;
  occupancy: Occupancy;
  minTier?: TierKind;
}

/**
 * Live offers per property id: active room types that fit the occupancy (and minTier), with
 * occupancy.rooms rooms free on every night, each with its active rate plans quoted. Room types are
 * ordered top tier first; a room type without a quotable plan is left out.
 */
export async function findOffers(
  deps: HotelDeps,
  request: OfferRequest,
): Promise<Map<string, RoomOffer[]>> {
  const offers = new Map<string, RoomOffer[]>();
  if (request.properties.length === 0) return offers;
  const checkInTimes = new Map(request.properties.map((p) => [p.id, p.checkInTime]));
  const roomTypes = (
    await deps.db.orm.public.RoomType.where((room) => room.propertyId.in([...checkInTimes.keys()]))
      .where({ active: true })
      .include('tier')
      .include('ratePlans', (plans) => plans.where({ active: true }).include('cancellationPolicy'))
      .all()
  ).filter(
    (room) =>
      fitsOccupancy(room.maxGuests, request.occupancy) &&
      (request.minTier === undefined || tierKindAtLeast(room.tierKind, request.minTier)),
  );
  const availability = await getAvailability(deps, {
    roomTypeIds: roomTypes.map((room) => room.id),
    stay: request.stay,
  });
  const free = new Map(availability.map((entry) => [entry.roomTypeId, entry.availableRooms]));
  const rooms = await Promise.all(
    roomTypes
      .filter((room) => (free.get(room.id) ?? 0) >= request.occupancy.rooms)
      .map(async (room) => {
        const availableRooms = free.get(room.id) ?? 0;
        const quoted = await Promise.all(
          room.ratePlans.map((plan) =>
            quotePlan(deps, request, plan, checkInTimes.get(room.propertyId) as string),
          ),
        );
        const ratePlans = quoted
          .filter((offer): offer is RatePlanOffer => offer !== null)
          .sort((a, b) => a.quote.totalYen - b.quote.totalYen || compareText(a.code, b.code));
        const offer: RoomOffer = {
          roomTypeId: room.id,
          code: room.code,
          name: room.name,
          tier: tierView(room.tier),
          maxGuests: room.maxGuests,
          availableRooms,
          scarce: availableRooms <= deps.settings.scarcityThreshold,
          ratePlans,
        };
        return { propertyId: room.propertyId, offer };
      }),
  );
  for (const { propertyId, offer } of rooms) {
    if (offer.ratePlans.length === 0) continue;
    const list = offers.get(propertyId) ?? [];
    list.push(offer);
    offers.set(propertyId, list);
  }
  for (const list of offers.values()) {
    list.sort((a, b) => a.tier.rank - b.tier.rank || compareText(a.code, b.code));
  }
  return offers;
}

interface PlanRow {
  id: string;
  code: string;
  name: LocalizedText;
  refundable: boolean;
  cancellationPolicy: { code: string; rules: readonly CancellationRule[] } | null;
}

/** Null when a night has no rate (RATE_NOT_AVAILABLE): that plan is not offered. */
async function quotePlan(
  deps: HotelDeps,
  request: OfferRequest,
  plan: PlanRow,
  checkInTime: string,
): Promise<RatePlanOffer | null> {
  try {
    const quote = await quoteRatePlan(deps.db, {
      ratePlanId: plan.id,
      stay: request.stay,
      occupancy: request.occupancy,
    });
    const policy = buildPolicySnapshot({
      refundable: plan.refundable,
      policyCode: plan.cancellationPolicy?.code ?? null,
      rules: plan.refundable ? (plan.cancellationPolicy?.rules ?? []) : [],
      checkIn: request.stay.checkIn,
      checkInTime,
    });
    return {
      ratePlanId: plan.id,
      code: plan.code,
      name: plan.name,
      refundable: plan.refundable,
      quote,
      policy,
    };
  } catch (error) {
    if (isHotelError(error) && error.code === 'RATE_NOT_AVAILABLE') return null;
    throw error;
  }
}
