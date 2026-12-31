const KINDS = {
  property: 1,
  tier: 2,
  roomType: 3,
  ratePlan: 4,
  policy: 5,
  fee: 6,
  amenity: 7,
  photo: 8,
  review: 9,
  profile: 10,
  hold: 11,
  booking: 12,
  nearby: 13,
} as const;

export type FixtureKind = keyof typeof KINDS;

/** A stable UUID for the n-th fixture of a kind, so seeds and tests can refer to rows by id. */
export function fixtureId(kind: FixtureKind, n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffffffff)
    throw new RangeError(`bad fixture number ${n}`);
  const kindHex = KINDS[kind].toString(16).padStart(3, '0');
  return `00000000-0000-4000-8${kindHex}-${n.toString(16).padStart(12, '0')}`;
}
