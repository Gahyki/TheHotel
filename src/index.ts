export { clientKeyFor, type HeaderSource, readClientIp } from './core/client.ts';
export { type Clock, systemClock } from './core/clock.ts';
export { createHotelDeps, type HotelDeps } from './core/deps.ts';
export {
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  type ErrorCode,
  type FieldIssue,
  HotelError,
  type HotelErrorDetails,
  isHotelError,
  validationError,
} from './core/errors.ts';
export {
  DEFAULT_SETTINGS,
  type HotelSettings,
  MIN_CLIENT_KEY_SECRET_LENGTH,
  resolveSettings,
} from './core/settings.ts';
export {
  assertTierLadder,
  type TierPlace,
  type TierRank,
  tierAtLeast,
  tierKindAtLeast,
  tierKindOrder,
} from './core/tiers.ts';
export * from './core/types.ts';
export {
  type Contract,
  contract,
  createHotelDb,
  type HotelDb,
  type HotelDbOptions,
  type HotelQueryable,
  type HotelTx,
} from './db/client.ts';
