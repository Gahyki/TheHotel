import { describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { DEFAULT_GUEST_NAME_RULES, type GuestNameRules } from '../core/types.ts';
import type { GuestInput, GuestProfileView } from './types.ts';
import {
  detectNameScript,
  normalizeEmail,
  normalizePhone,
  validateGuestInput,
  validateProfilePatch,
} from './validation.ts';

// The site's locales: guests may book only in these.
const SITE = { locales: ['en', 'ja', 'zh-CN', 'zh-TW', 'ko', 'de-CH', 'ru'] };
// A site whose guests must give their names in Latin script too (to match a passport, say).
const ROMANIZED: GuestNameRules = { latinForm: 'required', familyName: 'required' };
const validate = (input: GuestInput, rules?: GuestNameRules) =>
  validateGuestInput(input, SITE, rules);
const patchOf = (
  current: GuestProfileView,
  patch: Parameters<typeof validateProfilePatch>[1],
  rules: GuestNameRules = ROMANIZED,
) => validateProfilePatch(current, patch, SITE, rules);

const base: GuestInput = {
  givenName: 'Taro',
  familyName: 'Yamada',
  email: 'taro@example.com',
  phone: '+81 90-1234-5678',
  locale: 'ja',
};

function issuesOf(run: () => unknown): Array<{ path: string; code: string }> {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(HotelError);
    expect((error as HotelError).code).toBe('VALIDATION_FAILED');
    return (error as HotelError).details.issues ?? [];
  }
  throw new Error('expected VALIDATION_FAILED');
}

const guestIssues = (input: Partial<GuestInput> | null, rules: GuestNameRules = ROMANIZED) =>
  issuesOf(() => validate(input === null ? (null as never) : { ...base, ...input }, rules));

describe('validateGuestInput: names in any script', () => {
  it('keeps 王小明 with Wang Xiaoming and normalizes the contact details', () => {
    expect(
      validate({
        givenName: ' 小明 ',
        familyName: '王',
        givenNameLatin: 'Xiaoming',
        familyNameLatin: ' Wang ',
        email: ' Wang.Xiaoming@Example.COM ',
        phone: '+86 138 0013 8000',
        locale: 'zh-CN',
        marketingEmailConsent: true,
        specialRequests: '  高楼层  ',
      }),
    ).toEqual({
      givenName: '小明',
      familyName: '王',
      nameScript: 'Hani',
      givenNameLatin: 'Xiaoming',
      familyNameLatin: 'Wang',
      email: 'wang.xiaoming@example.com',
      phoneE164: '+8613800138000',
      phoneCountry: 'CN',
      locale: 'zh-CN',
      marketingEmailConsent: true,
      specialRequests: '高楼层',
    });
  });

  it('reads 山田太郎 as Hani, kana names as Hira or Kana and kanji with kana as Jpan (ISO 15924)', () => {
    const japanese = (givenName: string, familyName: string) =>
      validate({
        ...base,
        givenName,
        familyName,
        givenNameLatin: 'Taro',
        familyNameLatin: 'Yamada',
      }).nameScript;
    expect(japanese('太郎', '山田')).toBe('Hani');
    expect(japanese('たろう', 'やまだ')).toBe('Hira');
    expect(japanese('タロウ', 'ヤマダ')).toBe('Kana');
    expect(japanese('ﾀﾛｳ', 'ﾔﾏﾀﾞ')).toBe('Kana');
    expect(japanese('タロウ', 'やまだ')).toBe('Hrkt');
    expect(japanese('さくら', '山田')).toBe('Jpan');
    expect(japanese('ルーク', '佐々木')).toBe('Jpan');
  });

  it('keeps 김민준 with Kim Minjun', () => {
    const guest = validate({
      ...base,
      givenName: '민준',
      familyName: '김',
      givenNameLatin: 'Minjun',
      familyNameLatin: 'Kim',
      phone: '010-1234-5678',
      phoneCountry: 'KR',
      locale: 'ko',
    });
    expect(guest).toMatchObject({
      givenName: '민준',
      familyName: '김',
      nameScript: 'Hang',
      givenNameLatin: 'Minjun',
      familyNameLatin: 'Kim',
      phoneE164: '+821012345678',
      phoneCountry: 'KR',
    });
  });

  it('takes Latin names with diacritics as their own Latin-script form', () => {
    for (const [givenName, familyName] of [
      ['José', 'Núñez'],
      ['Văn An', 'Nguyễn'],
      ['Zoë', "O'Brien-Łukasiewicz"],
      ['Søren', 'Kierkegård'],
    ] as const) {
      expect(validate({ ...base, givenName, familyName })).toMatchObject({
        givenName,
        familyName,
        nameScript: 'Latn',
        givenNameLatin: givenName,
        familyNameLatin: familyName,
      });
    }
  });

  it('keeps full-width and decomposed Latin names as typed but folds their Latin-script form', () => {
    expect(validate({ ...base, givenName: 'Ｔａｒｏ', familyName: 'Garci\u0301a' })).toMatchObject({
      givenName: 'Ｔａｒｏ',
      familyName: 'Garci\u0301a',
      nameScript: 'Latn',
      givenNameLatin: 'Taro',
      familyNameLatin: 'Garc\u00eda',
    });
    expect(
      validate({
        ...base,
        givenName: '太郎',
        familyName: '山田',
        givenNameLatin: '\u3000Ｔａｒｏ',
        familyNameLatin: 'ＹＡＭＡＤＡ',
      }),
    ).toMatchObject({ givenName: '太郎', givenNameLatin: 'Taro', familyNameLatin: 'YAMADA' });
  });

  it('keeps a given Latin-script form of a Latin name', () => {
    expect(validate({ ...base, givenName: 'José', givenNameLatin: 'Jose' })).toMatchObject({
      givenName: 'José',
      givenNameLatin: 'Jose',
      familyNameLatin: 'Yamada',
    });
  });

  it('takes a name in any script without a Latin-script form unless the site requires one', () => {
    expect(DEFAULT_GUEST_NAME_RULES.latinForm).toBe('optional');
    for (const [givenName, familyName, script, locale] of [
      ['Иван', 'Петров', 'Cyrl', 'ru'],
      ['민준', '김', 'Hang', 'ko'],
      ['小明', '王', 'Hani', 'zh-CN'],
      ['Νίκος', 'Παπαδόπουλος', 'Grek', 'en'],
      ['สมชาย', 'ใจดี', 'Thai', 'en'],
      ['أحمد', 'الحسن', 'Arab', 'en'],
      ['अमित', 'शर्मा', 'Deva', 'en'],
    ] as const) {
      expect(validate({ ...base, givenName, familyName, locale })).toMatchObject({
        givenName,
        familyName,
        nameScript: script,
        givenNameLatin: null,
        familyNameLatin: null,
        locale,
      });
    }
    // A Latin form that is given is kept, and one that is not Latin is still refused.
    expect(
      validate({ ...base, givenName: 'Иван', familyName: 'Петров', givenNameLatin: 'Ivan' }),
    ).toMatchObject({ givenNameLatin: 'Ivan', familyNameLatin: null });
    expect(
      guestIssues(
        { givenName: 'Иван', familyName: 'Петров', familyNameLatin: 'Петров' },
        DEFAULT_GUEST_NAME_RULES,
      ),
    ).toEqual([{ path: 'guest.familyNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' }]);
  });

  it('requires a family name unless the site lets guests with one name book', () => {
    expect(DEFAULT_GUEST_NAME_RULES.familyName).toBe('required');
    expect(guestIssues({ givenName: 'Sukarno', familyName: '' }, DEFAULT_GUEST_NAME_RULES)).toEqual(
      [{ path: 'guest.familyName', code: 'NAME_INVALID' }],
    );
    const oneName: GuestNameRules = { latinForm: 'optional', familyName: 'optional' };
    for (const familyName of ['', '  ', null, undefined]) {
      expect(validate({ ...base, givenName: 'Sukarno', familyName }, oneName)).toMatchObject({
        givenName: 'Sukarno',
        familyName: null,
        nameScript: 'Latn',
        givenNameLatin: 'Sukarno',
        familyNameLatin: null,
      });
    }
    // Still checked when given, and a Latin form needs the name it is a form of.
    expect(guestIssues({ familyName: '<b>' }, oneName)).toEqual([
      { path: 'guest.familyName', code: 'NAME_INVALID' },
    ]);
    expect(guestIssues({ familyName: '', familyNameLatin: 'Kim' }, oneName)).toEqual([
      { path: 'guest.familyNameLatin', code: 'NAME_INVALID' },
    ]);
    // With a Latin form required, a one-name guest in another script gives one for that name.
    expect(
      guestIssues(
        { givenName: 'ဗိုလ်', familyName: null },
        { latinForm: 'required', familyName: 'optional' },
      ),
    ).toEqual([{ path: 'guest.givenNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' }]);
  });

  it('requires a Latin-script name for each part that is not Latin where the site asks for one', () => {
    const native = { givenName: '小明', familyName: '王' };
    expect(guestIssues(native)).toEqual([
      { path: 'guest.givenNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
      { path: 'guest.familyNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
    ]);
    expect(guestIssues({ ...native, givenNameLatin: 'Xiaoming', familyNameLatin: '  ' })).toEqual([
      { path: 'guest.familyNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
    ]);
    expect(guestIssues({ ...native, givenNameLatin: 'Xiaoming', familyNameLatin: null })).toEqual([
      { path: 'guest.familyNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
    ]);
    expect(guestIssues({ ...native, givenNameLatin: '小明', familyNameLatin: 'Wang王' })).toEqual([
      { path: 'guest.givenNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
      { path: 'guest.familyNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
    ]);
    for (const [givenName, familyName] of [
      ['たろう', 'やまだ'],
      ['민준', '김'],
      ['Иван', 'Петров'],
    ] as const) {
      expect(guestIssues({ givenName, familyName })).toHaveLength(2);
      expect(validate({ ...base, givenName, familyName }).givenNameLatin).toBeNull();
    }
    expect(guestIssues({ givenName: 'Anna', familyName: '山田' })).toEqual([
      { path: 'guest.familyNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
    ]);
  });

  it('refuses a Latin-script form that breaks a name rule', () => {
    expect(
      guestIssues({
        givenName: '小明',
        familyName: '王',
        givenNameLatin: 'Xiao\tming',
        familyNameLatin: 'Wang',
      }),
    ).toEqual([{ path: 'guest.givenNameLatin', code: 'NAME_INVALID' }]);
    expect(guestIssues({ familyName: '', familyNameLatin: '---' })).toEqual([
      { path: 'guest.familyName', code: 'NAME_INVALID' },
      { path: 'guest.familyNameLatin', code: 'NAME_INVALID' },
    ]);
  });

  it('trims names, including ideographic spaces', () => {
    expect(validate({ ...base, givenName: '\u3000Taro\n', familyName: '\tYamada ' })).toMatchObject(
      { givenName: 'Taro', familyName: 'Yamada' },
    );
  });

  it('limits a name to 100 characters, counting code points', () => {
    const astral = '𠮷'.repeat(100);
    expect(validate({ ...base, givenName: astral, givenNameLatin: 'Yoshi' }).givenName).toBe(
      astral,
    );
    expect(validate({ ...base, givenName: 'a'.repeat(100) }).givenName).toHaveLength(100);
    expect(guestIssues({ givenName: 'a'.repeat(101) })).toEqual([
      { path: 'guest.givenName', code: 'NAME_INVALID' },
    ]);
    expect(guestIssues({ familyName: '𠮷'.repeat(101), familyNameLatin: 'Yoshi' })).toEqual([
      { path: 'guest.familyName', code: 'NAME_INVALID' },
    ]);
  });

  it('rejects angle brackets, so a name carries no markup', () => {
    expect(guestIssues({ givenName: '<a href="https://evil.example/">Claim refund</a>' })).toEqual([
      { path: 'guest.givenName', code: 'NAME_INVALID' },
    ]);
    expect(guestIssues({ familyName: '陳', familyNameLatin: '＜b＞Chen' })).toEqual([
      { path: 'guest.familyNameLatin', code: 'NAME_INVALID' },
    ]);
    expect(validate({ ...base, familyName: "O'Brien-Smith" }).familyName).toBe("O'Brien-Smith");
  });

  it('rejects control and invisible formatting characters but keeps joiners', () => {
    for (const bad of [
      'Ta\u0000ro',
      'Ta\tro',
      'Ta\nro',
      'Ta\u0085ro',
      'Ta\u200bro',
      'Ta\u202ero',
      'Ta\u2066ro',
      'Ta\ufeffro',
      'Ta\u2028ro',
      'Ta\u2029ro',
      'Ta\ue000ro',
      'Ta\ud800ro',
    ]) {
      expect(guestIssues({ givenName: bad })).toEqual([
        { path: 'guest.givenName', code: 'NAME_INVALID' },
      ]);
    }
    expect(validate({ ...base, givenName: 'Ta\u200dro' }).givenName).toBe('Ta\u200dro');
    expect(validate({ ...base, givenName: 'Ta\u200cro' }).givenName).toBe('Ta\u200cro');
  });

  it('needs a name with at least one letter', () => {
    for (const bad of ['', '   ', '123', '-', '・']) {
      expect(guestIssues({ familyName: bad })).toEqual([
        { path: 'guest.familyName', code: 'NAME_INVALID' },
      ]);
    }
  });
});

describe('validateGuestInput: email', () => {
  it('folds full-width forms, trims and lower-cases', () => {
    expect(validate({ ...base, email: ' Taro.Yamada+Trip@Example.CO.JP ' }).email).toBe(
      'taro.yamada+trip@example.co.jp',
    );
    expect(validate({ ...base, email: 'ｔａｒｏ＠ｅｘａｍｐｌｅ．ｊｐ' }).email).toBe(
      'taro@example.jp',
    );
  });

  it('takes a domain in any script, stored in its ASCII form so both spellings are one guest', () => {
    const forms: Array<[string, string]> = [
      ['anna@bücher.de', 'anna@xn--bcher-kva.de'],
      ['Anna@BÜCHER.de', 'anna@xn--bcher-kva.de'],
      ['anna@xn--bcher-kva.de', 'anna@xn--bcher-kva.de'],
      ['ivan@почта.рф', 'ivan@xn--80a1acny.xn--p1ai'],
      ['taro@例え.jp', 'taro@xn--r8jz45g.jp'],
      ['li@例子.中国', 'li@xn--fsqu00a.xn--fiqs8s'],
    ];
    for (const [typed, stored] of forms) {
      expect(validate({ ...base, email: typed }).email).toBe(stored);
      expect(normalizeEmail(typed)).toBe(stored);
    }
    // A local part in another script needs SMTPUTF8, which this does not take.
    expect(guestIssues({ email: 'иван@почта.рф' })).toEqual([
      { path: 'guest.email', code: 'EMAIL_INVALID' },
    ]);
  });

  it('accepts ordinary addresses', () => {
    for (const email of [
      "o'brien@example.ie",
      'a_b-c@mail.example-host.com',
      'x@xn--wgv71a119e.jp',
      `${'a'.repeat(64)}@example.com`,
      `a@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.${'e'.repeat(56)}.com`,
    ]) {
      expect(validate({ ...base, email }).email).toBe(email);
    }
  });

  it('rejects what cannot be delivered to', () => {
    for (const email of [
      '',
      'taro',
      'taro@',
      '@example.com',
      'taro@example',
      'taro@localhost',
      'taro@example.c',
      'taro@1.2.3.4',
      'taro@-example.com',
      'taro@example-.com',
      'taro@exa_mple.com',
      'taro..yamada@example.com',
      '.taro@example.com',
      'taro.@example.com',
      'ta ro@example.com',
      'taro@@example.com',
      '太郎@example.com',
      'taro@例え..jp',
      'taro@例え/x.jp',
      'taro@例え.jp/x.com',
      'taro@例え.jp?x.com',
      'taro@例え%2ejp',
      'taro@a%2eb.jp',
      `${'a'.repeat(65)}@example.com`,
      `a@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.${'e'.repeat(57)}.com`,
    ]) {
      expect(guestIssues({ email })).toEqual([{ path: 'guest.email', code: 'EMAIL_INVALID' }]);
    }
    expect(guestIssues({ email: 42 as never })).toEqual([
      { path: 'guest.email', code: 'EMAIL_INVALID' },
    ]);
  });
});

describe('validateGuestInput: phone', () => {
  const phone = (value: string, phoneCountry?: string | null) => {
    const guest = validate({ ...base, phone: value, phoneCountry });
    return [guest.phoneE164, guest.phoneCountry];
  };

  it('reads international and national numbers into E.164', () => {
    expect(phone('+86 138 0013 8000')).toEqual(['+8613800138000', 'CN']);
    expect(phone('0912-345-678', 'TW')).toEqual(['+886912345678', 'TW']);
    expect(phone('010-1234-5678', 'KR')).toEqual(['+821012345678', 'KR']);
    expect(phone('090-1234-5678', 'JP')).toEqual(['+819012345678', 'JP']);
    expect(phone('+81 90-1234-5678')).toEqual(['+819012345678', 'JP']);
    expect(phone('+82 10 1234 5678')).toEqual(['+821012345678', 'KR']);
    expect(phone('+886 912 345 678')).toEqual(['+886912345678', 'TW']);
    expect(phone('13800138000', 'CN')).toEqual(['+8613800138000', 'CN']);
  });

  it('accepts landlines and toll-free numbers but not a mobile with a digit missing', () => {
    expect(phone('+81 3-1234-5678')).toEqual(['+81312345678', 'JP']);
    expect(phone('0120-123-456', 'JP')).toEqual(['+81120123456', 'JP']);
    expect(phone('+82 2 1234 5678')).toEqual(['+82212345678', 'KR']);
    expect(phone('+86 10 1234 5678')).toEqual(['+861012345678', 'CN']);
    expect(phone('+886 2 2345 6789')).toEqual(['+886223456789', 'TW']);
    for (const [value, phoneCountry] of [
      ['+81 90 1234 567', null],
      ['090-1234-567', 'JP'],
      ['+86 138 0013 800', null],
      ['+86 100 0013 8000', null],
    ] as const) {
      expect(guestIssues({ phone: value, phoneCountry })).toEqual([
        { path: 'guest.phone', code: 'PHONE_INVALID' },
      ]);
    }
  });

  it('covers every other country code', () => {
    expect(phone('+44 20 7946 0958')).toEqual(['+442079460958', 'GB']);
    expect(phone('+1 212 555 0123')).toEqual(['+12125550123', 'US']);
    expect(phone('+1 416 555 0123')).toEqual(['+14165550123', 'CA']);
    expect(phone('+852 9123 4567')).toEqual(['+85291234567', 'HK']);
    expect(phone('+65 8123 4567')).toEqual(['+6581234567', 'SG']);
    expect(phone('020 7946 0958', 'GB')).toEqual(['+442079460958', 'GB']);
  });

  it('accepts full-width digits and a lower-case country, and takes the country from the number', () => {
    expect(phone('＋８１\u3000９０－１２３４－５６７８')).toEqual(['+819012345678', 'JP']);
    expect(phone('０９０ー１２３４ー５６７８', 'jp')).toEqual(['+819012345678', 'JP']);
    expect(phone('+82 10-1234-5678', 'JP')).toEqual(['+821012345678', 'KR']);
    expect(phone(' 090-1234-5678 ', ' JP ')).toEqual(['+819012345678', 'JP']);
    expect(phone('+81 90-1234-5678', '')).toEqual(['+819012345678', 'JP']);
  });

  it('gives PHONE_INVALID for garbage and for what E.164 cannot hold', () => {
    for (const [value, phoneCountry] of [
      ['garbage', null],
      ['garbage', 'JP'],
      ['', 'JP'],
      ['090-1234-5678', null],
      ['+81 90', null],
      ['+81 90-1234-5678-9012', null],
      ['call me on +81 90-1234-5678', null],
      ['+81 3-1234-5678 ext. 123', null],
      ['+800 1234 5678', null],
      ['+0 123 456 789', null],
    ] as const) {
      expect(guestIssues({ phone: value, phoneCountry })).toEqual([
        { path: 'guest.phone', code: 'PHONE_INVALID' },
      ]);
    }
    expect(guestIssues({ phone: 819012345678 as never })).toEqual([
      { path: 'guest.phone', code: 'PHONE_INVALID' },
    ]);
  });

  it('reports an unknown phoneCountry at its own path', () => {
    expect(guestIssues({ phone: '+81 90-1234-5678', phoneCountry: 'XX' })).toEqual([
      { path: 'guest.phoneCountry', code: 'PHONE_INVALID' },
    ]);
    expect(guestIssues({ phone: '090-1234-5678', phoneCountry: 'Japan' })).toEqual([
      { path: 'guest.phone', code: 'PHONE_INVALID' },
      { path: 'guest.phoneCountry', code: 'PHONE_INVALID' },
    ]);
    expect(guestIssues({ phoneCountry: 81 as never })).toEqual([
      { path: 'guest.phoneCountry', code: 'PHONE_INVALID' },
    ]);
  });
});

describe('validateGuestInput: the rest', () => {
  it("needs one of the site's locales, which it keeps in canonical form", () => {
    for (const locale of ['fr', 'zh', 'de', 'not a tag', 42]) {
      expect(guestIssues({ locale: locale as never })).toEqual([
        { path: 'guest.locale', code: 'VALIDATION_FAILED' },
      ]);
    }
    for (const locale of SITE.locales) expect(validate({ ...base, locale }).locale).toBe(locale);
    expect(validate({ ...base, locale: 'zh-tw' }).locale).toBe('zh-TW');
    expect(validate({ ...base, locale: 'de-ch' }).locale).toBe('de-CH');
  });

  it('counts only an explicit true as marketing consent', () => {
    expect(validate(base).marketingEmailConsent).toBe(false);
    expect(
      validate({ ...base, marketingEmailConsent: 'true' as never }).marketingEmailConsent,
    ).toBe(false);
    expect(validate({ ...base, marketingEmailConsent: true }).marketingEmailConsent).toBe(true);
  });

  it('trims special requests, keeps line breaks and limits them to 1,000 characters', () => {
    expect(validate({ ...base, specialRequests: '   ' }).specialRequests).toBeNull();
    expect(validate({ ...base, specialRequests: null }).specialRequests).toBeNull();
    expect(
      validate({ ...base, specialRequests: ' Late arrival\r\n\tabout 23:00 ' }).specialRequests,
    ).toBe('Late arrival\r\n\tabout 23:00');
    expect(validate({ ...base, specialRequests: '𠮷'.repeat(1000) }).specialRequests).toHaveLength(
      2000,
    );
    for (const specialRequests of ['a'.repeat(1001), 'bell\u0007', 'hidden\u202e', 7 as never]) {
      expect(guestIssues({ specialRequests })).toEqual([
        { path: 'guest.specialRequests', code: 'VALIDATION_FAILED' },
      ]);
    }
  });

  it('reports every bad field once, in field order, and survives a malformed body', () => {
    expect(
      guestIssues({
        givenName: '',
        familyName: '王',
        email: 'nope',
        phone: 'nope',
        phoneCountry: 'XX',
        locale: 'xx' as never,
        specialRequests: 1 as never,
      }),
    ).toEqual([
      { path: 'guest.givenName', code: 'NAME_INVALID' },
      { path: 'guest.familyNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
      { path: 'guest.email', code: 'EMAIL_INVALID' },
      { path: 'guest.phone', code: 'PHONE_INVALID' },
      { path: 'guest.phoneCountry', code: 'PHONE_INVALID' },
      { path: 'guest.locale', code: 'VALIDATION_FAILED' },
      { path: 'guest.specialRequests', code: 'VALIDATION_FAILED' },
    ]);
    expect(guestIssues(null).map((issue) => issue.path)).toEqual([
      'guest.givenName',
      'guest.familyName',
      'guest.email',
      'guest.phone',
      'guest.locale',
    ]);
    expect(
      guestIssues({ givenName: 1 as never, familyNameLatin: {} as never }).map((i) => i.path),
    ).toEqual(['guest.givenName', 'guest.familyNameLatin']);
    expect(
      guestIssues({ givenName: '', familyName: '', givenNameLatin: '<', familyNameLatin: '<' }).map(
        (i) => i.path,
      ),
    ).toEqual([
      'guest.givenName',
      'guest.familyName',
      'guest.givenNameLatin',
      'guest.familyNameLatin',
    ]);
  });
});

describe('detectNameScript', () => {
  it('ignores characters every script shares and combining marks', () => {
    expect(detectNameScript('ルーク')).toBe('Kana');
    expect(detectNameScript("O'Brien-Smith Jr. 3")).toBe('Latn');
    expect(detectNameScript('e\u0301')).toBe('Latn');
    expect(detectNameScript('山田・太郎')).toBe('Hani');
    expect(detectNameScript('𠮷野')).toBe('Hani');
  });

  it('gives the ISO 15924 code of any script', () => {
    for (const [name, code] of [
      ['Ελένη', 'Grek'],
      ['Иван Петров', 'Cyrl'],
      ['Արամ', 'Armn'],
      ['გიორგი', 'Geor'],
      ['דוד', 'Hebr'],
      ['فاطمة', 'Arab'],
      ['अमित', 'Deva'],
      ['সুমন', 'Beng'],
      ['முருகன்', 'Taml'],
      ['สมชาย', 'Thai'],
      ['ສົມ', 'Laoo'],
      ['သူဇာ', 'Mymr'],
      ['សុខា', 'Khmr'],
      ['አበበ', 'Ethi'],
      ['ᏣᎳᎩ', 'Cher'],
      ['ㄅㄆ', 'Bopo'],
    ] as const) {
      expect(detectNameScript(name), name).toBe(code);
    }
  });

  it("names ISO 15924's mixes, and Zyyy for any other mix or no letters", () => {
    expect(detectNameScript('山田はなこ')).toBe('Jpan');
    expect(detectNameScript('はなこ ハナコ')).toBe('Hrkt');
    expect(detectNameScript('金 민준')).toBe('Kore');
    expect(detectNameScript('陳ㄅ')).toBe('Hanb');
    expect(detectNameScript('李 Lee')).toBe('Zyyy');
    expect(detectNameScript('Иван Smith')).toBe('Zyyy');
    expect(detectNameScript('김 たろう')).toBe('Zyyy');
    expect(detectNameScript('123')).toBe('Zyyy');
    expect(detectNameScript('')).toBe('Zyyy');
  });
});

describe('normalizeEmail and normalizePhone', () => {
  it('normalizes an email without judging it', () => {
    expect(normalizeEmail('  ＡＢＣ@Example.com\u3000')).toBe('abc@example.com');
    expect(normalizeEmail('not an email')).toBe('not an email');
  });

  it('returns E.164 and the number’s country, or throws PHONE_INVALID', () => {
    expect(normalizePhone('090-1234-5678', 'JP')).toEqual({ e164: '+819012345678', country: 'JP' });
    expect(normalizePhone('+886 912 345 678')).toEqual({ e164: '+886912345678', country: 'TW' });
    for (const [input, country] of [
      ['garbage', 'JP'],
      ['090-1234-5678', null],
      ['+81 90-1234-5678', 'XX'],
    ] as const) {
      expect(() => normalizePhone(input, country)).toThrow(
        expect.objectContaining({ code: 'PHONE_INVALID' }),
      );
    }
  });
});

describe('validateProfilePatch', () => {
  const current: GuestProfileView = {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'taro@example.com',
    givenName: '太郎',
    familyName: '山田',
    nameScript: 'Hani',
    givenNameLatin: 'Taro',
    familyNameLatin: 'Yamada',
    phoneE164: '+819012345678',
    phoneCountry: 'JP',
    preferredLocale: 'ja',
    marketingEmailConsent: false,
    marketingEmailConsentAt: null,
    termsAcceptedAt: null,
    detailsBookingId: null,
    anonymizedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  const patchIssues = (patch: Parameters<typeof validateProfilePatch>[1]) =>
    issuesOf(() => patchOf(current, patch));

  it('writes nothing for an empty patch', () => {
    expect(patchOf(current, {})).toEqual({});
  });

  it('checks the merged names and detects their script again', () => {
    expect(patchOf(current, { givenName: ' さくら ', givenNameLatin: 'Sakura' })).toEqual({
      givenName: 'さくら',
      familyName: '山田',
      nameScript: 'Jpan',
      givenNameLatin: 'Sakura',
      familyNameLatin: 'Yamada',
    });
    expect(patchOf(current, { familyName: 'Smith' })).toMatchObject({
      familyName: 'Smith',
      familyNameLatin: 'Smith',
      nameScript: 'Zyyy',
    });
    expect(patchIssues({ givenNameLatin: 'たろう' })).toEqual([
      { path: 'givenNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
    ]);
    expect(patchIssues({ familyName: '\u0000' })).toEqual([
      { path: 'familyName', code: 'NAME_INVALID' },
    ]);
  });

  it('takes a changed name part’s Latin-script form from the patch, never the stored one', () => {
    const latin = {
      ...current,
      givenName: 'Taro',
      familyName: 'Yamada',
      nameScript: 'Latn',
    };
    expect(patchOf(latin, { givenName: 'Jiro' })).toEqual({
      givenName: 'Jiro',
      familyName: 'Yamada',
      nameScript: 'Latn',
      givenNameLatin: 'Jiro',
      familyNameLatin: 'Yamada',
    });
    expect(patchOf(latin, { familyName: 'Suzuki' })).toMatchObject({
      givenNameLatin: 'Taro',
      familyNameLatin: 'Suzuki',
    });
    expect(patchIssues({ givenName: '次郎' })).toEqual([
      { path: 'givenNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
    ]);
    expect(patchIssues({ familyName: '鈴木', givenName: null as never })).toEqual([
      { path: 'familyNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
    ]);
    expect(patchOf(current, { givenName: '次郎', givenNameLatin: 'Jiro' })).toEqual({
      givenName: '次郎',
      familyName: '山田',
      nameScript: 'Hani',
      givenNameLatin: 'Jiro',
      familyNameLatin: 'Yamada',
    });
    expect(patchOf(current, { givenNameLatin: 'Tarou' })).toMatchObject({
      givenName: '太郎',
      givenNameLatin: 'Tarou',
      familyNameLatin: 'Yamada',
    });
  });

  it('leaves a changed part in another script without a Latin form where the site asks for none', () => {
    expect(patchOf(current, { givenName: '次郎' }, DEFAULT_GUEST_NAME_RULES)).toEqual({
      givenName: '次郎',
      familyName: '山田',
      nameScript: 'Hani',
      givenNameLatin: null,
      familyNameLatin: 'Yamada',
    });
  });

  it('reads a national phone with the profile’s country and stores the number’s country', () => {
    expect(patchOf(current, { phoneE164: '080-9876-5432' })).toEqual({
      phoneE164: '+818098765432',
      phoneCountry: 'JP',
    });
    expect(patchOf(current, { phoneE164: '0912-345-678', phoneCountry: 'TW' })).toEqual({
      phoneE164: '+886912345678',
      phoneCountry: 'TW',
    });
    expect(patchOf(current, { phoneCountry: 'KR' })).toEqual({
      phoneE164: '+819012345678',
      phoneCountry: 'JP',
    });
    expect(patchIssues({ phoneE164: 'garbage', phoneCountry: 'XX' })).toEqual([
      { path: 'phoneE164', code: 'PHONE_INVALID' },
      { path: 'phoneCountry', code: 'PHONE_INVALID' },
    ]);
  });

  it('checks the preferred locale', () => {
    expect(patchOf(current, { preferredLocale: 'ko' })).toEqual({
      preferredLocale: 'ko',
    });
    expect(patchIssues({ preferredLocale: 'de' as never })).toEqual([
      { path: 'preferredLocale', code: 'VALIDATION_FAILED' },
    ]);
  });
});
