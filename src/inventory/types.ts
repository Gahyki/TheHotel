import type {
  HoldReleaseReason,
  HoldStatus,
  IsoDate,
  LocalizedText,
  LocalTime,
  Occupancy,
  PolicySnapshot,
  Stay,
} from '../core/types.ts';
import type { PriceQuote } from '../pricing/types.ts';
import type { TierView } from '../search/types.ts';

export interface AvailabilityQuery {
  roomTypeIds: readonly string[];
  stay: Stay;
}

export interface NightAvailability {
  date: IsoDate;
  total: number;
  /** Rooms held by unexpired holds or booked. Expired holds no longer count, even before the sweep. */
  inUse: number;
  available: number;
  stopSell: boolean;
}

export interface RoomTypeAvailability {
  roomTypeId: string;
  /** One entry per night of the stay; a night with no inventory row is reported with total 0. */
  nights: NightAvailability[];
  /** Rooms bookable for the whole stay: the minimum over the nights, 0 if any night is closed. */
  availableRooms: number;
}

export interface CreateHoldInput {
  ratePlanId: string;
  stay: Stay;
  occupancy: Occupancy;
  /** clientKeyFor(request headers, settings): HMAC-SHA256 hex of the client IP, or null when the cap is off. */
  clientKey: string | null;
}

export interface HoldView {
  id: string;
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  stay: Stay;
  occupancy: Occupancy;
  status: HoldStatus;
  expiresAt: Date;
  releasedAt: Date | null;
  releaseReason: HoldReleaseReason | null;
  /** The quote the guest reviews; placing the booking fails with PRICE_CHANGED if it moved. */
  quote: PriceQuote;
  policy: PolicySnapshot;
  /** What the guest-details and review step shows, read with the hold (even when sold out since). */
  property: { slug: string; name: LocalizedText; checkInTime: LocalTime; checkOutTime: LocalTime };
  roomType: { code: string; name: LocalizedText; tier: TierView };
  ratePlan: { code: string; name: LocalizedText; refundable: boolean };
}

export interface SweepResult {
  released: number;
}
