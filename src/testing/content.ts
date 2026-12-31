import type { IsoDate, Locale, LocalizedText } from '../core/types.ts';
import type { HotelQueryable } from '../db/client.ts';

export interface AmenityFixture {
  id?: string;
  code: string;
  icon: string;
  name: LocalizedText;
  sortOrder?: number;
}

export interface PhotoFixture {
  id?: string;
  /** Null or absent for a property photo; the lowest sortOrder property photo is the cover. */
  roomTypeId?: string | null;
  src: string;
  width: number;
  height: number;
  alt: LocalizedText;
  sortOrder?: number;
  credit?: string | null;
}

export interface ReviewFixture {
  id?: string;
  /** 'sample' until real, verified reviews replace them. */
  source: 'sample' | 'verified';
  /** 1 to 10. */
  rating: number;
  locale: Locale;
  title?: string | null;
  body: string;
  bodyTranslations?: LocalizedText | null;
  authorDisplayName: string;
  authorCountry?: string | null;
  stayedOn?: IsoDate | null;
  publishedAt: Date;
}

export interface NearbyPlaceFixture {
  id?: string;
  code: string;
  /** The site's icon and grouping key, e.g. 'beach' or 'supermarket'. */
  kind: string;
  name: LocalizedText;
  latitude: number;
  longitude: number;
  /** 1 to 600. */
  minutes: number;
  /** The site's id for how the trip is made, like kind: 'on_foot', 'drive', 'transit', 'boat'... */
  mode: string;
  sortOrder?: number;
}

export interface RateDayFixture {
  ratePlanId: string;
  date: IsoDate;
  nightlyRate: number;
}

export interface PropertyContentFixture {
  propertyId: string;
  /** Codes of amenities already inserted with insertAmenities. */
  amenityCodes?: readonly string[];
  /** Amenity codes per room type id. */
  roomTypeAmenityCodes?: Readonly<Record<string, readonly string[]>>;
  photos?: readonly PhotoFixture[];
  reviews?: readonly ReviewFixture[];
  nearby?: readonly NearbyPlaceFixture[];
  /** Date-specific rates that replace a plan's nightly rate. */
  rateDays?: readonly RateDayFixture[];
}

/** Inserts amenities in one statement; a code that already exists is kept as it is. Returns the rows added. */
export async function insertAmenities(
  db: HotelQueryable,
  amenities: readonly AmenityFixture[],
): Promise<number> {
  if (amenities.length === 0) return 0;
  return db.orm.public.Amenity.createAndCount(
    amenities.map((amenity) => ({ ...amenity, sortOrder: amenity.sortOrder ?? 0 })),
    { onConflict: 'skip', conflictOn: ['code'] },
  );
}

/**
 * Inserts a property's amenity links, photos, reviews, nearby places and rate days, one statement
 * per table. Throws on an amenity code that does not exist. Pass a transaction to make it atomic.
 */
export async function insertPropertyContent(
  db: HotelQueryable,
  content: PropertyContentFixture,
): Promise<void> {
  const orm = db.orm.public;
  const { propertyId } = content;
  const roomTypeCodes = Object.entries(content.roomTypeAmenityCodes ?? {});
  const codes = [
    ...new Set([...(content.amenityCodes ?? []), ...roomTypeCodes.flatMap(([, list]) => list)]),
  ];
  const amenityIds = new Map<string, string>();
  if (codes.length > 0) {
    const rows = await orm.Amenity.where((a) => a.code.in(codes))
      .select('id', 'code')
      .all();
    for (const row of rows) amenityIds.set(row.code, row.id);
    const missing = codes.filter((code) => !amenityIds.has(code));
    if (missing.length > 0) throw new Error(`unknown amenity codes: ${missing.join(', ')}`);
  }
  const idOf = (code: string) => amenityIds.get(code) as string;
  if (content.amenityCodes?.length) {
    await orm.PropertyAmenity.createAndCount(
      [...new Set(content.amenityCodes)].map((code) => ({ propertyId, amenityId: idOf(code) })),
    );
  }
  const roomLinks = roomTypeCodes.flatMap(([roomTypeId, list]) =>
    [...new Set(list)].map((code) => ({ roomTypeId, amenityId: idOf(code) })),
  );
  if (roomLinks.length > 0) await orm.RoomTypeAmenity.createAndCount(roomLinks);
  if (content.photos?.length) {
    await orm.Photo.createAndCount(
      content.photos.map((photo, index) => ({
        ...photo,
        propertyId,
        roomTypeId: photo.roomTypeId ?? null,
        sortOrder: photo.sortOrder ?? index,
        credit: photo.credit ?? null,
      })),
    );
  }
  if (content.reviews?.length) {
    await orm.Review.createAndCount(
      content.reviews.map((review) => ({
        ...review,
        propertyId,
        title: review.title ?? null,
        bodyTranslations: review.bodyTranslations ?? null,
        authorCountry: review.authorCountry ?? null,
        stayedOn: review.stayedOn ?? null,
      })),
    );
  }
  if (content.nearby?.length) {
    await orm.NearbyPlace.createAndCount(
      content.nearby.map((nearby, index) => ({
        ...nearby,
        propertyId,
        sortOrder: nearby.sortOrder ?? index,
      })),
    );
  }
  if (content.rateDays?.length) {
    await orm.RateDay.createAndCount([...content.rateDays]);
  }
}
