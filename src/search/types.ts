import type {
  IsoDate,
  Locale,
  LocalizedText,
  Occupancy,
  PolicySnapshot,
  Stay,
  TierKind,
} from '../core/types.ts';
import type { PriceQuote } from '../pricing/types.ts';

export interface SearchQuery {
  region?: string;
  area?: string;
  stay: Stay;
  occupancy: Occupancy;
  /** Keeps room types whose tier class is this or better (tierKindAtLeast); omit for every tier. */
  minTier?: TierKind;
}

export interface PhotoView {
  src: string;
  width: number;
  height: number;
  alt: LocalizedText;
}

export interface AmenityView {
  code: string;
  icon: string;
  name: LocalizedText;
}

export interface RatingSummary {
  /** Mean of 1-10 ratings, one decimal. */
  average: number;
  count: number;
  /** True while any counted review is sample content. */
  includesSamples: boolean;
}

export interface TierView {
  id: string;
  kind: TierKind;
  /** 0 is the top tier (always Double King). */
  rank: number;
  code: string;
  name: LocalizedText;
}

export interface RatePlanOffer {
  ratePlanId: string;
  code: string;
  name: LocalizedText;
  refundable: boolean;
  quote: PriceQuote;
  policy: PolicySnapshot;
}

export interface RoomOffer {
  roomTypeId: string;
  code: string;
  name: LocalizedText;
  tier: TierView;
  maxGuests: number;
  availableRooms: number;
  /** True only when availableRooms is at or below settings.scarcityThreshold (real inventory). */
  scarce: boolean;
  ratePlans: RatePlanOffer[];
}

export interface PropertySearchHit {
  propertyId: string;
  slug: string;
  name: LocalizedText;
  tagline: LocalizedText;
  region: string;
  area: string;
  rating: RatingSummary | null;
  photo: PhotoView | null;
  /** Cheapest tax-inclusive total among the offers. */
  fromTotalYen: number;
  /** Rooms that fit the occupancy and are free for every night; tiers ordered top first. */
  offers: RoomOffer[];
}

export interface SearchResult {
  stay: Stay;
  occupancy: Occupancy;
  hits: PropertySearchHit[];
}

export interface RoomTypeView {
  id: string;
  code: string;
  name: LocalizedText;
  description: LocalizedText;
  tier: TierView;
  maxGuests: number;
  sizeSqm: number;
  beds: { king: number; queen: number; double: number; single: number; sofa: number };
  amenities: AmenityView[];
  photos: PhotoView[];
}

export interface ReviewView {
  id: string;
  source: 'sample' | 'verified';
  rating: number;
  locale: Locale;
  title: string | null;
  body: string;
  bodyTranslations: LocalizedText | null;
  authorDisplayName: string;
  authorCountry: string | null;
  stayedOn: IsoDate | null;
  publishedAt: Date;
}

export interface PropertyDetail {
  id: string;
  slug: string;
  name: LocalizedText;
  tagline: LocalizedText;
  description: LocalizedText;
  region: string;
  area: string;
  address: {
    postalCode: string;
    prefecture: string;
    municipality: string;
    streetAddress: string;
    building: string | null;
    romanized: string;
  };
  location: { latitude: number; longitude: number };
  timezone: 'Asia/Tokyo';
  checkInTime: string;
  checkOutTime: string;
  /** Ordered top first: tiers[0] is the Double King tier. */
  tiers: TierView[];
  roomTypes: RoomTypeView[];
  amenities: AmenityView[];
  photos: PhotoView[];
  rating: RatingSummary | null;
  /** Present when a stay was asked for. */
  offers: RoomOffer[] | null;
}
