import { describe, expect, it } from 'vitest';
import { ERROR_CODES, type ErrorCode } from '../core/errors.ts';
import { LOCALES, type Locale } from '../core/types.ts';
import { DECLINE_CODES, type DeclineCode } from '../payments/port.ts';
import { declineMessage, errorMessage, errorMessages } from './messages.ts';

describe('errorMessage', () => {
  it('has a non-empty message for every error code in every locale', () => {
    for (const locale of LOCALES) {
      for (const code of ERROR_CODES) {
        const message = errorMessage(code, locale);
        expect(message.trim(), `${locale} ${code}`).not.toBe('');
        expect(message, `${locale} ${code}`).not.toBe(code);
      }
    }
  });

  it('covers the hold limit, media type and payment-in-progress codes in every locale', () => {
    for (const locale of LOCALES) {
      for (const code of [
        'HOLD_LIMIT_REACHED',
        'UNSUPPORTED_MEDIA_TYPE',
        'PAYMENT_IN_PROGRESS',
      ] as const) {
        expect(errorMessage(code, locale)).not.toBe(errorMessage('INTERNAL', locale));
      }
    }
    expect(errorMessage('HOLD_LIMIT_REACHED', 'en')).toMatch(/on hold/);
    expect(errorMessage('PAYMENT_IN_PROGRESS', 'en')).toMatch(/still being processed/);
  });

  it('translates every message and gives each code its own message', () => {
    for (const locale of LOCALES) {
      const messages = ERROR_CODES.map((code) => errorMessage(code, locale));
      expect(new Set(messages).size, locale).toBe(ERROR_CODES.length);
      if (locale === 'en') continue;
      for (const code of ERROR_CODES) {
        expect(errorMessage(code, locale), `${locale} ${code}`).not.toBe(errorMessage(code, 'en'));
      }
    }
    for (const code of ERROR_CODES) {
      expect(errorMessage(code, 'zh-CN'), code).not.toBe(errorMessage(code, 'zh-TW'));
    }
  });

  it('falls back to the generic message for codes and locales it does not know', () => {
    expect(errorMessage('NO_SUCH_CODE' as ErrorCode, 'ja')).toBe(errorMessage('INTERNAL', 'ja'));
    expect(errorMessage('constructor' as ErrorCode, 'ko')).toBe(errorMessage('INTERNAL', 'ko'));
    expect(errorMessage('HOLD_EXPIRED', 'fr' as Locale)).toBe(errorMessage('HOLD_EXPIRED', 'en'));
    expect(errorMessage('HOLD_EXPIRED', 'toString' as Locale)).toBe(
      errorMessage('HOLD_EXPIRED', 'en'),
    );
  });
});

describe('errorMessages', () => {
  it('returns the whole table for a locale, one entry per code', () => {
    for (const locale of LOCALES) {
      const table = errorMessages(locale);
      expect(Object.keys(table).sort()).toEqual([...ERROR_CODES].sort());
      for (const code of ERROR_CODES) expect(table[code]).toBe(errorMessage(code, locale));
    }
  });

  it('hands out a copy, so a caller cannot change the shared table', () => {
    const table = errorMessages('ja');
    table.INTERNAL = 'changed';
    expect(errorMessage('INTERNAL', 'ja')).not.toBe('changed');
    expect(errorMessages('ja').INTERNAL).not.toBe('changed');
  });
});

describe('declineMessage', () => {
  it('has a non-empty, translated message for every DECLINE_CODES entry in every locale', () => {
    for (const locale of LOCALES) {
      const messages = DECLINE_CODES.map((code) => declineMessage(code, locale));
      expect(new Set(messages).size, locale).toBe(DECLINE_CODES.length);
      for (const code of DECLINE_CODES) {
        const message = declineMessage(code, locale);
        expect(message.trim(), `${locale} ${code}`).not.toBe('');
        if (locale !== 'en') expect(message).not.toBe(declineMessage(code, 'en'));
      }
    }
  });

  it('falls back to the generic decline for codes it does not know', () => {
    expect(declineMessage('stolen_card' as DeclineCode, 'zh-TW')).toBe(
      declineMessage('other', 'zh-TW'),
    );
    expect(declineMessage('expired_card', 'xx' as Locale)).toBe(
      declineMessage('expired_card', 'en'),
    );
  });
});
