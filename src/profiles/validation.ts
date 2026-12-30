import parsePhoneNumber, { isSupportedCountry } from 'libphonenumber-js/max';
import { type ErrorCode, type FieldIssue, HotelError, validationError } from '../core/errors.ts';
import type { Locale, NameScript } from '../core/types.ts';
import { canonicalLocale } from '../i18n/locale.ts';
import type { GuestInput, GuestProfileView, ProfilePatch, ValidGuest } from './types.ts';

// Browser-safe (exported by /client): no database code, no node: modules, here or in helpers.

const NAME_MAX_LENGTH = 100;
const SPECIAL_REQUESTS_MAX_LENGTH = 1000;
// Controls, surrogates, private use, line and paragraph separators, and format characters except
// the zero-width non-joiner and joiner that some scripts write names with.
const CONTROL = /[\p{Cc}\p{Cs}\p{Co}\p{Zl}\p{Zp}]|(?![\u200c\u200d])\p{Cf}/u;
const CONTROL_EXCEPT_LINE_BREAKS =
  /(?![\t\n\r])[\p{Cc}\p{Cs}\p{Co}\p{Zl}\p{Zp}]|(?![\u200c\u200d])\p{Cf}/u;
const LETTER = /\p{L}/u;
// No name needs angle brackets: refusing them keeps markup out of pages that forget to escape.
const MARKUP = /[<>]/;
const NEUTRAL = /[\p{Script=Common}\p{Script=Inherited}]/u;
const SCRIPTS: ReadonlyArray<readonly [RegExp, NameScript]> = [
  [/\p{Script=Latin}/u, 'latin'],
  [/\p{Script=Han}/u, 'han'],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, 'kana'],
  [/\p{Script=Hangul}/u, 'hangul'],
];
const EMAIL_LOCAL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const EMAIL_DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

const NAME_PAIRS = [
  ['givenName', 'givenNameLatin'],
  ['familyName', 'familyNameLatin'],
] as const;

type NameField = (typeof NAME_PAIRS)[number][number];
type Report<F extends string> = (field: F, code: ErrorCode) => void;
interface Names {
  givenName: string;
  familyName: string;
  nameScript: NameScript;
  givenNameLatin: string;
  familyNameLatin: string;
}
type ProfileChanges = Partial<
  Names & { phoneE164: string; phoneCountry: string; preferredLocale: Locale }
>;

/** The site's locales: an I18n, or settings.i18n once resolveSettings made them canonical. */
export interface SiteLocales {
  locales: readonly Locale[];
}

/** The locale as one of the site's, canonical; null when the site does not offer it. */
function siteLocale(value: unknown, site: SiteLocales): Locale | null {
  const locale = canonicalLocale(value);
  return locale !== null && site.locales.includes(locale) ? locale : null;
}

/**
 * The guest's details, checked and normalized; the locale must be one of the site's. Throws
 * VALIDATION_FAILED with one issue per bad field, at `guest.<field>` as in the body of
 * POST /bookings: NAME_INVALID (empty, over 100
 * characters, a control character, < or >, or no letter), NAME_ROMANIZATION_REQUIRED (a name part
 * not in Latin script without a Latin-script form), EMAIL_INVALID, PHONE_INVALID (also for
 * phoneCountry), VALIDATION_FAILED (locale, specialRequests). Names are kept as typed, trimmed;
 * Latin-script forms are also NFKC-folded, so full-width letters become ASCII.
 */
export function validateGuestInput(input: GuestInput, site: SiteLocales): ValidGuest {
  const source: Partial<Record<keyof GuestInput, unknown>> = input ?? {};
  const issues: FieldIssue[] = [];
  const report: Report<keyof GuestInput> = (field, code) =>
    issues.push({ path: `guest.${field}`, code });
  const names = checkNames(source, report);
  const email = typeof source.email === 'string' ? normalizeEmail(source.email) : '';
  if (!isEmail(email)) report('email', 'EMAIL_INVALID');
  const phone = checkPhone(source.phone, source.phoneCountry, (field, code) =>
    report(field === 'number' ? 'phone' : 'phoneCountry', code),
  );
  const locale = siteLocale(source.locale, site);
  if (!locale) report('locale', 'VALIDATION_FAILED');
  const specialRequests = checkSpecialRequests(source.specialRequests);
  if (specialRequests === undefined) report('specialRequests', 'VALIDATION_FAILED');
  if (issues.length > 0 || !names || !phone || !locale || specialRequests === undefined) {
    throw validationError(issues);
  }
  return {
    ...names,
    email,
    phoneE164: phone.e164,
    phoneCountry: phone.country,
    locale,
    marketingEmailConsent: source.marketingEmailConsent === true,
    specialRequests,
  };
}

/**
 * The script of a name's letters: latin, han, kana (hiragana or katakana), hangul, other (another
 * script, or no letters), or mixed when more than one appears. Characters every script shares
 * (spaces, punctuation, digits, ー) and combining marks are ignored.
 */
export function detectNameScript(name: string): NameScript {
  const found = new Set<NameScript>();
  for (const char of name) {
    if (NEUTRAL.test(char)) continue;
    found.add(SCRIPTS.find(([pattern]) => pattern.test(char))?.[1] ?? 'other');
  }
  const [only] = found;
  return found.size > 1 ? 'mixed' : (only ?? 'other');
}

const FAMILY_FIRST =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Common}\p{Script=Inherited}]+$/u;

/**
 * True when every letter of the name is Han, kana or Hangul (山田太郎, 山田はなこ, 김민준): it is
 * written family name first. Every other name (Latin, Cyrillic, Thai, Greek, or mixed with one of
 * them) is written given name first.
 */
export function writesFamilyNameFirst(familyName: string, givenName: string): boolean {
  return FAMILY_FIRST.test(`${familyName}${givenName}`);
}

/** Full-width forms folded (NFKC), trimmed and lower-cased. Does not check the address. */
export function normalizeEmail(email: string): string {
  return email.normalize('NFKC').trim().toLowerCase();
}

/**
 * E.164 via libphonenumber-js (max metadata, which knows the ranges each country has allocated, so a
 * mobile number with a digit missing is refused); supports every
 * country code, a national format with defaultCountry (ISO 3166-1 alpha-2) and full-width digits.
 * Throws PHONE_INVALID otherwise, for a number with an extension and for one of no country (+800
 * and the other non-geographic codes).
 */
export function normalizePhone(
  input: string,
  defaultCountry?: string | null,
): { e164: string; country: string } {
  const codes: ErrorCode[] = [];
  const phone = checkPhone(input, defaultCountry, (_field, code) => codes.push(code));
  if (!phone || codes.length > 0) throw new HotelError('PHONE_INVALID', 'Invalid phone number');
  return phone;
}

/**
 * The columns a profile patch writes. The merged names pass the same rules as a booking's guest
 * and nameScript is detected again. A name part in the patch takes its Latin-script form from the
 * patch only: copied when the new part is Latin, else NAME_ROMANIZATION_REQUIRED. A phone is read
 * with phoneCountry, else the profile's country, for a national format, and the stored country is
 * the number's. Throws VALIDATION_FAILED with issues at the patch's field names.
 */
export function validateProfilePatch(
  current: GuestProfileView,
  patch: ProfilePatch,
  site: SiteLocales,
): ProfileChanges {
  const issues: FieldIssue[] = [];
  const report: Report<keyof ProfilePatch> = (field, code) => issues.push({ path: field, code });
  const changes: ProfileChanges = {};
  if (NAME_PAIRS.flat().some((field) => patch[field] !== undefined)) {
    const merged: Partial<Record<NameField, unknown>> = {};
    for (const [native, latin] of NAME_PAIRS) {
      const replaced = patch[native] !== undefined && patch[native] !== null;
      merged[native] = patch[native] ?? current[native];
      merged[latin] = replaced ? patch[latin] : (patch[latin] ?? current[latin]);
    }
    Object.assign(changes, checkNames(merged, report));
  }
  if (patch.phoneE164 !== undefined || patch.phoneCountry !== undefined) {
    const phone = checkPhone(
      patch.phoneE164 ?? current.phoneE164,
      patch.phoneCountry ?? current.phoneCountry,
      (field, code) => report(field === 'number' ? 'phoneE164' : 'phoneCountry', code),
    );
    if (phone) Object.assign(changes, { phoneE164: phone.e164, phoneCountry: phone.country });
  }
  if (patch.preferredLocale !== undefined) {
    const locale = siteLocale(patch.preferredLocale, site);
    if (locale) changes.preferredLocale = locale;
    else report('preferredLocale', 'VALIDATION_FAILED');
  }
  if (issues.length > 0) throw validationError(issues);
  return changes;
}

function checkNames(
  values: Partial<Record<NameField, unknown>>,
  report: Report<NameField>,
): Names | null {
  const givenName = nativeName(values.givenName);
  const familyName = nativeName(values.familyName);
  if (givenName === null) report('givenName', 'NAME_INVALID');
  if (familyName === null) report('familyName', 'NAME_INVALID');
  const givenNameLatin = latinName(givenName, values.givenNameLatin);
  const familyNameLatin = latinName(familyName, values.familyNameLatin);
  if (typeof givenNameLatin !== 'string') report('givenNameLatin', givenNameLatin.code);
  if (typeof familyNameLatin !== 'string') report('familyNameLatin', familyNameLatin.code);
  if (
    givenName === null ||
    familyName === null ||
    typeof givenNameLatin !== 'string' ||
    typeof familyNameLatin !== 'string'
  ) {
    return null;
  }
  return {
    givenName,
    familyName,
    nameScript: detectNameScript(`${familyName} ${givenName}`),
    givenNameLatin,
    familyNameLatin,
  };
}

/** Trimmed, or null when it breaks a name rule. */
function nativeName(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  const valid =
    name !== '' &&
    [...name].length <= NAME_MAX_LENGTH &&
    !CONTROL.test(name) &&
    !MARKUP.test(name) &&
    LETTER.test(name);
  return valid ? name : null;
}

/** The Latin-script form of a name part (NFKC); the part itself when it is Latin and none was given. */
function latinName(native: string | null, value: unknown): string | { code: ErrorCode } {
  const missing =
    value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
  if (missing) {
    if (native === null) return '';
    if (detectNameScript(native) !== 'latin') return { code: 'NAME_ROMANIZATION_REQUIRED' };
  }
  const source = missing ? native : value;
  const latin = nativeName(typeof source === 'string' ? source.normalize('NFKC') : source);
  if (latin === null) return { code: 'NAME_INVALID' };
  return detectNameScript(latin) === 'latin' ? latin : { code: 'NAME_ROMANIZATION_REQUIRED' };
}

function isEmail(email: string): boolean {
  const at = email.lastIndexOf('@');
  if (at < 1 || email.length > 254) return false;
  const local = email.slice(0, at);
  return local.length <= 64 && EMAIL_LOCAL.test(local) && EMAIL_DOMAIN.test(email.slice(at + 1));
}

function checkPhone(
  value: unknown,
  countryValue: unknown,
  report: Report<'number' | 'country'>,
): { e164: string; country: string } | null {
  const code = typeof countryValue === 'string' ? countryValue.trim().toUpperCase() : countryValue;
  const hint = typeof code === 'string' && isSupportedCountry(code) ? code : undefined;
  const text = typeof value === 'string' ? value.normalize('NFKC').trim() : '';
  const phone = parsePhoneNumber(text, { defaultCountry: hint, extract: false });
  const country = phone?.isValid() && !phone.ext ? phone.country : undefined;
  if (!phone || !country) report('number', 'PHONE_INVALID');
  if (hint === undefined && code !== '' && code !== null && code !== undefined) {
    report('country', 'PHONE_INVALID');
  }
  return phone && country ? { e164: phone.number, country } : null;
}

/** Trimmed, null when empty, undefined when it breaks a rule. */
function checkSpecialRequests(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (text === '') return null;
  const valid =
    [...text].length <= SPECIAL_REQUESTS_MAX_LENGTH && !CONTROL_EXCEPT_LINE_BREAKS.test(text);
  return valid ? text : undefined;
}
