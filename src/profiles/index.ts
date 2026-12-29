export {
  eraseProfile,
  findProfileByEmail,
  getProfile,
  getStayHistory,
  updateMarketingConsent,
  updateProfile,
  upsertProfileForBooking,
} from './store.ts';
export type {
  EraseOutcome,
  GuestInput,
  GuestProfileView,
  ProfilePatch,
  StayHistoryEntry,
  ValidGuest,
} from './types.ts';
export {
  detectNameScript,
  normalizeEmail,
  normalizePhone,
  validateGuestInput,
} from './validation.ts';
