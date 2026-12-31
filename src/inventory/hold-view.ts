import { buildPolicySnapshot } from '../cancellation/policy.ts';
import { HotelError, isHotelError } from '../core/errors.ts';
import type {
  CancellationRule,
  IsoDate,
  LocalTime,
  PolicySnapshot,
  TierKind,
  TimeZone,
} from '../core/types.ts';
import type { HotelQueryable } from '../db/client.ts';
import { textOf } from '../db/json.ts';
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

export interface PlanWithPolicy {
  refundable: boolean;
  cancellationPolicy: { code: string; rules: readonly CancellationRule[] } | null;
}

/** A rate plan's policy for a check-in, or null when its stored rules break the policy rules. */
export function planPolicy(
  plan: PlanWithPolicy,
  checkIn: IsoDate,
  property: { timezone: TimeZone; checkInTime: LocalTime },
): PolicySnapshot | null {
  try {
    return buildPolicySnapshot({
      refundable: plan.refundable,
      policyCode: plan.cancellationPolicy?.code ?? null,
      rules: plan.cancellationPolicy?.rules ?? [],
      timezone: property.timezone,
      checkIn,
      checkInTime: property.checkInTime,
    });
  } catch (error) {
    if (isHotelError(error) && error.code === 'CANCELLATION_RULES_INVALID') return null;
    throw error;
  }
}

/** The offer's policy. Stored rules that break the policy rules are a server fault (500). */
export function policyFor(offer: Offer, checkIn: IsoDate): PolicySnapshot {
  const policy = planPolicy(offer, checkIn, offer.roomType.property);
  if (!policy) throw new Error(`rate plan ${offer.id} has invalid cancellation rules`);
  return policy;
}

/** The policy the guest reviews and the booking stores: the hold's own snapshot. */
export function holdPolicy(
  hold: Pick<HoldRow, 'policySnapshot' | 'checkIn'>,
  offer: Offer,
): PolicySnapshot {
  const kept = hold.policySnapshot as unknown as PolicySnapshot | null;
  return kept ?? policyFor(offer, hold.checkIn as IsoDate);
}

/** The re-quote is not what the hold was made at: another total, or another currency. */
export function quoteMoved(
  hold: Pick<HoldRow, 'quotedTotal' | 'quotedCurrency'>,
  quote: Pick<PriceQuote, 'total' | 'currency'>,
): boolean {
  return (
    quote.total !== hold.quotedTotal ||
    (hold.quotedCurrency !== null && quote.currency !== hold.quotedCurrency)
  );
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
    priceChanged: quoteMoved(hold, quote),
    policy,
    property: {
      slug: property.slug,
      name: textOf(property.name),
      timezone: property.timezone,
      checkInTime: property.checkInTime,
      checkOutTime: property.checkOutTime,
    },
    roomType: {
      code: roomType.code,
      name: textOf(roomType.name),
      tier: {
        id: tier.id,
        kind: tier.kind as TierKind,
        rank: tier.rank,
        code: tier.code,
        name: textOf(tier.name),
      },
    },
    ratePlan: { code: offer.code, name: textOf(offer.name), refundable: offer.refundable },
  };
}

/**
 * The hold as the guest-details and review step shows it. A hold with a booking shows the booking's
 * stored quote and policy; otherwise the quote is worked out again from the rate plan (priceChanged
 * when it moved) and the policy is the one the hold stored, which the booking will store.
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
  return toHoldView(hold, offer, quote, holdPolicy(hold, offer));
}
