import { buildPolicySnapshot } from '../cancellation/policy.ts';
import { HotelError } from '../core/errors.ts';
import type { IsoDate, PolicySnapshot, TierKind } from '../core/types.ts';
import type { HotelQueryable } from '../db/client.ts';
import { quoteRatePlan } from '../pricing/load.ts';
import type { PriceQuote } from '../pricing/types.ts';
import type { HoldRow } from './hold-rows.ts';
import type { HoldView } from './types.ts';

/** A rate plan with its policy, room type (and tier) and property, whatever their availability. */
export async function loadOffer(db: HotelQueryable, ratePlanId: string) {
  const plan = await db.orm.public.RatePlan.where({ id: ratePlanId })
    .include('cancellationPolicy')
    .include('roomType', (roomType) => roomType.include('tier').include('property'))
    .first();
  const roomType = plan?.roomType;
  if (!plan || !roomType?.tier || !roomType.property) return null;
  return { ...plan, roomType: { ...roomType, tier: roomType.tier, property: roomType.property } };
}

export type Offer = NonNullable<Awaited<ReturnType<typeof loadOffer>>>;

export function isBookable(offer: Offer): boolean {
  return offer.active && offer.roomType.active && offer.roomType.property.active;
}

export function policyFor(offer: Offer, checkIn: IsoDate): PolicySnapshot {
  return buildPolicySnapshot({
    refundable: offer.refundable,
    policyCode: offer.cancellationPolicy?.code ?? null,
    rules: offer.cancellationPolicy?.rules ?? [],
    checkIn,
    checkInTime: offer.roomType.property.checkInTime,
  });
}

export function toHoldView(
  hold: HoldRow,
  offer: Offer,
  quote: PriceQuote,
  policy: PolicySnapshot,
): HoldView {
  const { roomType } = offer;
  const { property, tier } = roomType;
  return {
    id: hold.id,
    propertyId: hold.propertyId,
    roomTypeId: hold.roomTypeId,
    ratePlanId: hold.ratePlanId,
    stay: { checkIn: hold.checkIn as IsoDate, checkOut: hold.checkOut as IsoDate },
    occupancy: { adults: hold.adults, children: hold.children, rooms: hold.rooms },
    status: hold.status,
    expiresAt: hold.expiresAt,
    releasedAt: hold.releasedAt,
    releaseReason: hold.releaseReason,
    quote,
    policy,
    property: {
      slug: property.slug,
      name: property.name,
      checkInTime: property.checkInTime,
      checkOutTime: property.checkOutTime,
    },
    roomType: {
      code: roomType.code,
      name: roomType.name,
      tier: {
        id: tier.id,
        kind: tier.kind as TierKind,
        rank: tier.rank,
        code: tier.code,
        name: tier.name,
      },
    },
    ratePlan: { code: offer.code, name: offer.name, refundable: offer.refundable },
  };
}

/**
 * The hold as the guest-details and review step shows it. A hold with a booking shows the booking's
 * stored quote and policy; otherwise both are worked out again from the rate plan.
 */
export async function loadHoldView(db: HotelQueryable, holdId: string): Promise<HoldView> {
  const hold = await db.orm.public.Hold.where({ id: holdId }).first();
  if (!hold) throw new HotelError('HOLD_NOT_FOUND', 'Hold not found', { holdId });
  const offer = await loadOffer(db, hold.ratePlanId);
  if (!offer) throw new HotelError('RATE_PLAN_NOT_FOUND', 'Rate plan not found');
  const booking = await db.orm.public.Booking.where({ holdId })
    .select('priceBreakdown', 'policySnapshot')
    .first();
  if (booking) {
    return toHoldView(
      hold,
      offer,
      booking.priceBreakdown as unknown as PriceQuote,
      booking.policySnapshot as unknown as PolicySnapshot,
    );
  }
  const stay = { checkIn: hold.checkIn as IsoDate, checkOut: hold.checkOut as IsoDate };
  const occupancy = { adults: hold.adults, children: hold.children, rooms: hold.rooms };
  const quote = await quoteRatePlan(db, { ratePlanId: hold.ratePlanId, stay, occupancy });
  return toHoldView(hold, offer, quote, policyFor(offer, stay.checkIn));
}
