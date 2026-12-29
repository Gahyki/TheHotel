export {
  ensureProfileForBooking,
  eraseProfile,
  findProfileByEmail,
  getProfile,
  getStayHistory,
  refreshProfileFromBooking,
  updateMarketingConsent,
  updateProfile,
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
