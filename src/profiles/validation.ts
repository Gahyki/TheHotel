import parsePhoneNumber, { isSupportedCountry } from 'libphonenumber-js/max';
import { type ErrorCode, type FieldIssue, HotelError, validationError } from '../core/errors.ts';
import {
  DEFAULT_GUEST_NAME_RULES,
  type GuestNameRules,
  type Locale,
  type NameScript,
} from '../core/types.ts';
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
// The Unicode scripts by their ISO 15924 codes (the Script property's short names), the ones most
// names are written in first. An engine whose Unicode predates a script skips it; its letters then
// read as Zzzz (uncoded), as that engine's Unicode has them.
const SCRIPT_CODES = (
  'Latn Cyrl Arab Hani Hira Kana Hang Deva Grek Hebr Thai Beng Taml Telu Knda Mlym Gujr Guru ' +
  'Orya Sinh Mymr Khmr Laoo Tibt Ethi Geor Armn Thaa Syrc Mong Bopo Yiii Tfng Cher Cans Nkoo ' +
  'Vaii Adlm Olck Mtei Java Bali Sund ' +
  'Aghb Ahom Armi Avst Bamu Bass Batk Berf Bhks Brah Brai Bugi Buhd Cakm Cari Cham Chrs Copt ' +
  'Cpmn Cprt Diak Dogr Dsrt Dupl Egyp Elba Elym Gara Glag Gong Gonm Goth Gran Gukh Hano Hatr ' +
  'Hluw Hmng Hmnp Hung Ital Kali Kawi Khar Khoj Kits Krai Kthi Lana Lepc Limb Lina Linb Lisu ' +
  'Lyci Lydi Mahj Maka Mand Mani Marc Medf Mend Merc Mero Miao Modi Mroo Mult Nagm Nand Narb ' +
  'Nbat Newa Nshu Ogam Onao Orkh Osge Osma Ougr Palm Pauc Perm Phag Phli Phlp Phnx Plrd Prti ' +
  'Rjng Rohg Runr Samr Sarb Saur Sgnw Shaw Shrd Sidd Sidt Sind Sogd Sogo Sora Soyo Sunu Sylo ' +
  'Tagb Takr Tale Talu Tang Tavt Tayo Tglg Tirh Tnsa Todr Tols Toto Tutg Ugar Vith Wara Wcho ' +
  'Xpeo Xsux Yezi Zanb'
).split(' ');
// ISO 15924's codes for scripts written together: Japanese, Korean, kana alone, Han with Bopomofo.
const MIXES: ReadonlyArray<readonly [NameScript, (scripts: ReadonlySet<string>) => boolean]> = [
  ['Hrkt', (found) => found.size === 2 && found.has('Hira') && found.has('Kana')],
  [
    'Jpan',
    (found) =>
      found.has('Hani') &&
      [...found].every((code) => code === 'Hani' || code === 'Hira' || code === 'Kana'),
  ],
  ['Kore', (found) => found.size === 2 && found.has('Hang') && found.has('Hani')],
  ['Hanb', (found) => found.size === 2 && found.has('Hani') && found.has('Bopo')],
];
let scriptPatterns: ReadonlyArray<readonly [NameScript, RegExp]> | undefined;

function scriptOf(char: string): NameScript {
  scriptPatterns ??= SCRIPT_CODES.flatMap((code): Array<readonly [NameScript, RegExp]> => {
    try {
      return [[code, new RegExp(`\\p{Script=${code}}`, 'u')]];
    } catch {
      return [];
    }
  });
  return scriptPatterns.find(([, pattern]) => pattern.test(char))?.[0] ?? 'Zzzz';
}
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
  familyName: string | null;
  nameScript: NameScript;
  givenNameLatin: string | null;
  familyNameLatin: string | null;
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
 * The guest's details, checked and normalized; the locale must be one of the site's, and the names
 * follow the site's rules (settings.guestNames; DEFAULT_GUEST_NAME_RULES when not given). Throws
 * VALIDATION_FAILED with one issue per bad field, at `guest.<field>` as in the body of
 * POST /bookings: NAME_INVALID (empty when required, over 100 characters, a control character,
 * < or >, or no letter; also a Latin form of a family name left empty), NAME_ROMANIZATION_REQUIRED
 * (a Latin-script form not in Latin script, or missing for a name part in another script when the
 * site requires one), EMAIL_INVALID, PHONE_INVALID (also for phoneCountry), VALIDATION_FAILED
 * (locale, specialRequests). Names are kept as typed, trimmed; Latin-script forms are also
 * NFKC-folded, so full-width letters become ASCII. A name part in Latin script is its own Latin
 * form; one in another script without a given form has none (null).
 */
export function validateGuestInput(
  input: GuestInput,
  site: SiteLocales,
  names: GuestNameRules = DEFAULT_GUEST_NAME_RULES,
): ValidGuest {
  const source: Partial<Record<keyof GuestInput, unknown>> = input ?? {};
  const issues: FieldIssue[] = [];
  const report: Report<keyof GuestInput> = (field, code) =>
    issues.push({ path: `guest.${field}`, code });
  const checked = checkNames(source, report, names);
  const email = typeof source.email === 'string' ? normalizeEmail(source.email) : '';
  if (!isEmail(email)) report('email', 'EMAIL_INVALID');
  const phone = checkPhone(source.phone, source.phoneCountry, (field, code) =>
    report(field === 'number' ? 'phone' : 'phoneCountry', code),
  );
  const locale = siteLocale(source.locale, site);
  if (!locale) report('locale', 'VALIDATION_FAILED');
  const specialRequests = checkSpecialRequests(source.specialRequests);
  if (specialRequests === undefined) report('specialRequests', 'VALIDATION_FAILED');
  if (issues.length > 0 || !checked || !phone || !locale || specialRequests === undefined) {
    throw validationError(issues);
  }
  return {
    ...checked,
    email,
    phoneE164: phone.e164,
    phoneCountry: phone.country,
    locale,
    marketingEmailConsent: source.marketingEmailConsent === true,
    specialRequests,
  };
}

/**
 * The ISO 15924 code of the script of a name's letters: 'Latn', 'Cyrl', 'Arab', 'Deva', 'Thai',
 * 'Hani', 'Hira', 'Kana', 'Hang', ... (any Unicode script). Letters of several scripts give ISO
 * 15924's code for that mix when it has one (Jpan: Han with kana, as in 山田はなこ; Kore: Hangul with
 * Han; Hrkt: hiragana with katakana; Hanb: Han with Bopomofo), else Zyyy (undetermined), as does a
 * name without letters. Characters every script shares (spaces, punctuation, digits, ー) and
 * combining marks are ignored.
 */
export function detectNameScript(name: string): NameScript {
  const found = new Set<NameScript>();
  for (const char of name) {
    if (NEUTRAL.test(char)) continue;
    found.add(scriptOf(char));
  }
  const [only] = found;
  if (found.size === 1 && only) return only;
  return MIXES.find(([, matches]) => found.size > 1 && matches(found))?.[0] ?? 'Zyyy';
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

// A domain of letters, marks, digits, dots and hyphens in any script: an internationalized name.
const UNICODE_DOMAIN = /^[\p{L}\p{M}\p{N}.-]+$/u;

/** An internationalized domain in its ASCII form (bücher.de -> xn--bcher-kva.de), else as given. */
function asciiDomain(domain: string): string {
  if (!/[^\p{ASCII}]/u.test(domain) || !UNICODE_DOMAIN.test(domain)) return domain;
  try {
    return new URL(`http://${domain}`).hostname;
  } catch {
    return domain;
  }
}

/**
 * Full-width forms folded (NFKC), trimmed and lower-cased, and an internationalized domain in its
 * ASCII form (IDNA, as browsers write it), so both spellings of an address are one guest. Does not
 * check the address.
 */
export function normalizeEmail(email: string): string {
  const text = email.normalize('NFKC').trim().toLowerCase();
  const at = text.lastIndexOf('@');
  return at < 0 ? text : `${text.slice(0, at + 1)}${asciiDomain(text.slice(at + 1))}`;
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
 * (`names`, the site's settings.guestNames) and nameScript is detected again. A name part in the
 * patch takes its Latin-script form from the patch only: copied when the new part is Latin, else
 * none, or NAME_ROMANIZATION_REQUIRED when the site requires one. A phone is read with
 * phoneCountry, else the profile's country, for a national format, and the stored country is the
 * number's. Throws VALIDATION_FAILED with issues at the patch's field names.
 */
export function validateProfilePatch(
  current: GuestProfileView,
  patch: ProfilePatch,
  site: SiteLocales,
  names: GuestNameRules = DEFAULT_GUEST_NAME_RULES,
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
    Object.assign(changes, checkNames(merged, report, names));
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

type Checked<T> = T | { code: ErrorCode };
const failed = <T>(value: Checked<T>): value is { code: ErrorCode } =>
  typeof value === 'object' && value !== null;

function checkNames(
  values: Partial<Record<NameField, unknown>>,
  report: Report<NameField>,
  rules: GuestNameRules,
): Names | null {
  const givenName = namePart(values.givenName, false);
  const familyName = namePart(values.familyName, rules.familyName === 'optional');
  const givenNameLatin = latinName(givenName, values.givenNameLatin, rules);
  const familyNameLatin = latinName(familyName, values.familyNameLatin, rules);
  const checked = { givenName, familyName, givenNameLatin, familyNameLatin };
  // In the input's field order, as the other fields report.
  for (const field of ['givenName', 'familyName', 'givenNameLatin', 'familyNameLatin'] as const) {
    const value = checked[field];
    if (failed(value)) report(field, value.code);
  }
  if (
    failed(givenName) ||
    givenName === null ||
    failed(familyName) ||
    failed(givenNameLatin) ||
    failed(familyNameLatin)
  ) {
    return null;
  }
  return {
    givenName,
    familyName,
    nameScript: detectNameScript(`${familyName ?? ''} ${givenName}`),
    givenNameLatin,
    familyNameLatin,
  };
}

function isBlank(value: unknown): boolean {
  return (
    value === null || value === undefined || (typeof value === 'string' && value.trim() === '')
  );
}

/** A name part as typed and trimmed; null when it may be and is left out; NAME_INVALID otherwise. */
function namePart(value: unknown, optional: boolean): Checked<string | null> {
  if (optional && isBlank(value)) return null;
  return nativeName(value) ?? { code: 'NAME_INVALID' };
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

/**
 * The Latin-script form of a name part (NFKC): the one given, else the part itself when it is
 * Latin, else none (null), or NAME_ROMANIZATION_REQUIRED when the site requires one. A form for a
 * part left out is NAME_INVALID; for a part that is itself invalid, the part's issue is enough.
 */
function latinName(
  native: Checked<string | null>,
  value: unknown,
  rules: GuestNameRules,
): Checked<string | null> {
  if (isBlank(value)) {
    if (native === null || failed(native)) return null;
    if (detectNameScript(native) !== 'Latn') {
      return rules.latinForm === 'required' ? { code: 'NAME_ROMANIZATION_REQUIRED' } : null;
    }
  } else if (native === null) {
    return { code: 'NAME_INVALID' };
  }
  const source = isBlank(value) ? native : value;
  const latin = nativeName(typeof source === 'string' ? source.normalize('NFKC') : source);
  if (latin === null) return { code: 'NAME_INVALID' };
  return detectNameScript(latin) === 'Latn' ? latin : { code: 'NAME_ROMANIZATION_REQUIRED' };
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
