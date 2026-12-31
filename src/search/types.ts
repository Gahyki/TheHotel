import type {
  CurrencyCode,
  IsoDate,
  Locale,
  LocalizedText,
  Money,
  Occupancy,
  PolicySnapshot,
  PropertyAddress,
  Stay,
  TierKind,
  TimeZone,
} from '../core/types.ts';
import type { FeeRule, PriceQuote } from '../pricing/types.ts';

export interface SearchQuery {
  /** A region code (Region.code). */
  region?: string;
  /** An area code within the region (Area.code). */
  area?: string;
  stay: Stay;
  occupancy: Occupancy;
  /**
   * A tier id (TierView.id): keeps room types whose tier is this one or better (tierAtLeast). In
   * that tier's property its ladder decides, elsewhere the class (kind). Omit for every tier.
   */
  minTier?: string;
}

/** A region or an area: its code (as used in URLs and SearchQuery) and its name. */
export interface PlaceView {
  code: string;
  name: LocalizedText;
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

/** One step of a property's own ladder. Show guests its name; kind is the cross-property class. */
export interface TierView {
  id: string;
  kind: TierKind;
  /** 0 is the property's top tier. */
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
  /**
   * Real inventory only: some of the room type's rooms for the stay are taken, and availableRooms is
   * at or below settings.scarcityThreshold. A one-room listing that is free is never scarce.
   */
  scarce: boolean;
  ratePlans: RatePlanOffer[];
}

export interface PropertySearchHit {
  propertyId: string;
  slug: string;
  name: LocalizedText;
  tagline: LocalizedText;
  region: PlaceView;
  area: PlaceView;
  rating: RatingSummary | null;
  /** The cover: the property photo (not a room's) with the lowest sortOrder. */
  photo: PhotoView | null;
  /** The property's currency: every amount of its offers is in it (never converted). */
  currency: CurrencyCode;
  /** Cheapest total among the offers, in currency. */
  fromTotal: Money;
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
  region: PlaceView;
  area: PlaceView;
  address: PropertyAddress;
  location: { latitude: number; longitude: number };
  /** IANA zone: the property's dates, check-in times and cancellation deadlines are in it. */
  timezone: TimeZone;
  checkInTime: string;
  checkOutTime: string;
  /** ISO 4217: every price of the property is in its minor unit. */
  currency: CurrencyCode;
  /** included: rates and taxable fees are entered with the tax in them. */
  tax: { name: LocalizedText; basisPoints: number; included: boolean };
  /**
   * Every fee a stay at the property pays, by code, as quotes add them: e.g. to show a from-price
   * with the mandatory fees in it before a stay is chosen (calendar prices leave them out).
   */
  fees: FeeRule[];
  /** The property's ladder, top first: tiers[0] is its top tier. */
  tiers: TierView[];
  roomTypes: RoomTypeView[];
  amenities: AmenityView[];
  photos: PhotoView[];
  /** Ordered by sortOrder. */
  nearby: NearbyPlaceView[];
  rating: RatingSummary | null;
  /** Present when a stay was asked for. */
  offers: RoomOffer[] | null;
}

export interface NearbyPlaceView {
  code: string;
  /** The site's icon and grouping key, e.g. 'beach' or 'supermarket'. */
  kind: string;
  name: LocalizedText;
  location: { latitude: number; longitude: number };
  /** Travel time from the property. */
  minutes: number;
  /**
   * The site's id for how the trip is made, like kind: e.g. 'on_foot', 'drive', 'transit', 'cycle'
   * or 'boat'. A lower-case letter, then lower-case letters, digits or _, at most 32 characters.
   */
  mode: string;
}

export interface PropertyListQuery {
  region?: string;
  area?: string;
}

/** A property before any dates are chosen (home page, map, region select). */
export interface PropertySummary {
  id: string;
  slug: string;
  name: LocalizedText;
  tagline: LocalizedText;
  region: PlaceView;
  area: PlaceView;
  location: { latitude: number; longitude: number };
  timezone: TimeZone;
  currency: CurrencyCode;
  /** The cover: the property photo (not a room's) with the lowest sortOrder. */
  photo: PhotoView | null;
  rating: RatingSummary | null;
}

export interface PropertyList {
  /** Active properties, by region and area sortOrder, then slug. */
  properties: PropertySummary[];
  /** Every listed property's reviews counted together; null when there are none. */
  rating: RatingSummary | null;
}

export interface PropertyCalendarQuery {
  propertyId: string;
  from: IsoDate;
  /** Exclusive; at most 92 nights after from. */
  to: IsoDate;
  occupancy: Occupancy;
}

/** One night of a property's calendar, for a date picker. */
export interface PropertyCalendarNight {
  date: IsoDate;
  /**
   * A stay may check in on this night: from today to today + bookingHorizonDays (in the property's
   * zone). Later nights are open only to stays that checked in by then, at most maxStayNights.
   */
  checkInAllowed: boolean;
  /**
   * Room types that fit the occupancy and have occupancy.rooms rooms free that night (not stopped),
   * with a rate. Empty for nights before today (in the property's zone) and nights no stay that
   * checks in within the booking horizon reaches.
   */
  roomTypeIds: string[];
  /**
   * The lowest nightly rate of one room among those room types' active rate plans (RateDay
   * overrides applied), as the property enters prices (with its tax in it when taxIncluded, before
   * the tax otherwise), before fees, in the property's currency; null when none is open. A "from"
   * price, never a stay total.
   */
  fromNightly: Money | null;
  /**
   * The tax on fromNightly (computeTax): the part of it that is tax when taxIncluded, else what the
   * tax adds on top. The site shows fromNightly, fromNightly + fromNightlyTax, or both, as its
   * market displays prices. Null when fromNightly is.
   */
  fromNightlyTax: Money | null;
  /** The property's prices include its tax (PropertyDetail.tax.included). */
  taxIncluded: boolean;
}
