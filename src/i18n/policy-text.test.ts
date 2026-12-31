import { afterEach, describe, expect, it } from 'vitest';
import { buildPolicySnapshot } from '../cancellation/policy.ts';
import { HotelError } from '../core/errors.ts';
import type { CancellationRule, IsoDate, PolicySnapshot } from '../core/types.ts';
import { type PolicyCopy, SHIPPED_CATALOGS } from './catalog.ts';
import { formatDateTime } from './format.ts';
import { createI18n } from './i18n.ts';
import { renderPolicyText } from './policy-text.ts';

const FLEX48: CancellationRule[] = [
  { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
  { hoursBeforeCheckIn: 24, chargeBasisPoints: 5_000 },
];
const LOCALES = ['en', 'ja', 'zh-CN', 'zh-TW', 'ko', 'fr'];
/** A whole policy copy for a language TheHotel ships none for: `own`, and a stand-in elsewhere. */
const whole = (own: Partial<PolicyCopy>): PolicyCopy => ({
  ...(Object.fromEntries(
    Object.keys(SHIPPED_CATALOGS.en?.policy ?? {}).map((key) => [key, `${key} {from} {until}.`]),
  ) as unknown as PolicyCopy),
  ...own,
});
const i18n = createI18n({ locales: LOCALES, defaultLocale: 'en' });

function snapshot(
  rules: readonly CancellationRule[] = FLEX48,
  options: { refundable?: boolean; timezone?: string; checkIn?: string } = {},
): PolicySnapshot {
  const refundable = options.refundable ?? true;
  return buildPolicySnapshot({
    refundable,
    policyCode: refundable ? 'flex48' : null,
    rules,
    timezone: options.timezone ?? 'Asia/Tokyo',
    checkIn: (options.checkIn ?? '2028-03-01') as IsoDate,
    checkInTime: '15:00',
  });
}

const render = (policy: PolicySnapshot, locale: string) => renderPolicyText(policy, locale, i18n);

describe('renderPolicyText', () => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it("states each window with its deadline in the property's zone, in English", () => {
    expect(render(snapshot(), 'en')).toBe(
      [
        'Free cancellation until Mon, Feb 28, 2028, 3:00 PM.',
        'After Mon, Feb 28, 2028, 3:00 PM and until Tue, Feb 29, 2028, 3:00 PM, cancelling costs 50% of the total price.',
        'After Tue, Feb 29, 2028, 3:00 PM, cancelling or not showing up costs 100% of the total price.',
        'All times are local time at the property (Japan Standard Time). Check-in is Wed, Mar 1, 2028, 3:00 PM.',
      ].join('\n'),
    );
  });

  it('states the same policy in Japanese', () => {
    expect(render(snapshot(), 'ja')).toBe(
      [
        '2028年2月28日(月) 15:00までは無料でキャンセルできます。',
        '2028年2月28日(月) 15:00を過ぎてから2028年2月29日(火) 15:00までのキャンセル料は合計金額の50%です。',
        '2028年2月29日(火) 15:00を過ぎてからのキャンセル、および無断不泊(ノーショー)の場合は、合計金額の100%を申し受けます。',
        '時刻はすべて施設の現地時間(日本標準時)です。チェックインは2028年3月1日(水) 15:00です。',
      ].join('\n'),
    );
  });

  it('names both deadlines, the charge and the zone in every shipped language', () => {
    const policy = snapshot();
    const free = new Date('2028-02-28T15:00:00+09:00');
    const half = new Date('2028-02-29T15:00:00+09:00');
    for (const locale of ['en', 'ja', 'zh-CN', 'zh-TW', 'ko']) {
      const text = render(policy, locale);
      expect(text).toContain(formatDateTime(free, 'Asia/Tokyo', locale));
      expect(text).toContain(formatDateTime(half, 'Asia/Tokyo', locale));
      expect(text).toContain('50%');
      expect(text).toContain('100%');
      expect(text).toContain(i18n.timeZoneLabel('Asia/Tokyo', locale, new Date(policy.checkInAt)));
      expect(text).not.toContain('JST');
      expect(text.split('\n')).toHaveLength(4);
    }
  });

  it('writes a locale without a catalog in the language its chain finds, dates included', () => {
    expect(render(snapshot(), 'fr')).toBe(render(snapshot(), 'en'));
    expect(render(snapshot(), 'en-GB').split('\n')[0]).toBe(
      'Free cancellation until Mon, 28 Feb 2028, 15:00.',
    );
    expect(render(snapshot(), 'toString')).toBe(render(snapshot(), 'en'));
  });

  it("uses the site's label for a zone and its own sentences", () => {
    const site = createI18n({
      locales: ['ja', 'de'],
      defaultLocale: 'ja',
      messages: {
        ja: { timeZones: { 'Asia/Tokyo': '日本時間' } },
        de: {
          policy: whole({
            free: 'Kostenlos stornierbar bis {until}.',
            footer: 'Alle Zeiten in {zone}. Anreise: {checkIn}.',
          }),
        },
      },
    });
    expect(renderPolicyText(snapshot(), 'ja', site).split('\n').at(-1)).toBe(
      '時刻はすべて施設の現地時間(日本時間)です。チェックインは2028年3月1日(水) 15:00です。',
    );
    const german = renderPolicyText(snapshot([], { timezone: 'Europe/Berlin' }), 'de', site);
    // Germany keeps daylight saving now (it did not in 1970), so its generic name has no "Normalzeit".
    expect(german.split('\n').at(-1)).toBe(
      'Alle Zeiten in Mitteleuropäische Zeit. Anreise: Mi., 1. März 2028, 15:00.',
    );
  });

  it('writes each deadline as the site writes times, and its zone wherever the copy asks', () => {
    const site = createI18n({
      locales: ['en', 'ko', 'zh-TW'],
      defaultLocale: 'en',
      dateTime: { time: { hour: '2-digit', hourCycle: 'h23' } },
      messages: {
        en: {
          timeZones: { 'Asia/Tokyo': 'JST' },
          policy: {
            free: 'Free cancellation until {until} {zone}.',
            after: 'From {from} {zone}, cancelling costs 100%.',
            always: 'Always 100% ({zone}).',
            nonRefundable: 'Non-refundable ({zone}).',
          },
        },
      },
    });
    // 351 hours before 15:00 on 1 March is midnight at the start of 16 February.
    const policy = snapshot([{ hoursBeforeCheckIn: 351, chargeBasisPoints: 0 }]);
    expect(renderPolicyText(policy, 'en', site)).toBe(
      [
        'Free cancellation until Wed, Feb 16, 2028, 00:00 JST.',
        'From Wed, Feb 16, 2028, 00:00 JST, cancelling costs 100%.',
        'All times are local time at the property (JST). Check-in is Wed, Mar 1, 2028, 15:00.',
      ].join('\n'),
    );
    expect(renderPolicyText(policy, 'ko', site).split('\n')[0]).toBe(
      '2028년 2월 16일 (수) 00:00까지는 무료로 취소할 수 있습니다.',
    );
    expect(renderPolicyText(policy, 'zh-TW', site)).toContain('2028年3月1日週三 15:00');
    expect(renderPolicyText(snapshot([]), 'en', site).split('\n')[0]).toBe('Always 100% (JST).');
    expect(renderPolicyText(snapshot([], { refundable: false }), 'en', site).split('\n')[0]).toBe(
      'Non-refundable (JST).',
    );
    expect(render(policy, 'en').split('\n')[0]).toBe(
      'Free cancellation until Wed, Feb 16, 2028, 12:00 AM.',
    );
  });

  it('gives deadlines across a clock change as elapsed hours, on the local clock', () => {
    // Check-in 15:00 on 13 March 2028 in New York; the clocks went forward on the 12th.
    const policy = snapshot(FLEX48, { timezone: 'America/New_York', checkIn: '2028-03-13' });
    expect(render(policy, 'en')).toBe(
      [
        'Free cancellation until Sat, Mar 11, 2028, 2:00 PM.',
        'After Sat, Mar 11, 2028, 2:00 PM and until Sun, Mar 12, 2028, 3:00 PM, cancelling costs 50% of the total price.',
        'After Sun, Mar 12, 2028, 3:00 PM, cancelling or not showing up costs 100% of the total price.',
        'All times are local time at the property (Eastern Time). Check-in is Mon, Mar 13, 2028, 3:00 PM.',
      ].join('\n'),
    );
    const kathmandu = render(snapshot(FLEX48, { timezone: 'Asia/Kathmandu' }), 'en-GB');
    expect(kathmandu.split('\n').at(-1)).toBe(
      'All times are local time at the property (Nepal Time). Check-in is Wed, 1 Mar 2028, 15:00.',
    );
  });

  it('names the zone as it is called at check-in, not as it was called in 1970', () => {
    const footer = (timezone: string, locale = 'en') =>
      render(snapshot(FLEX48, { timezone, checkIn: '2028-03-10' }), locale)
        .split('\n')
        .at(-1);
    // Portugal is on Western European time; in 1970 Lisbon kept Central European time.
    expect(footer('Europe/Lisbon')).toBe(
      'All times are local time at the property (Western European Time). Check-in is Fri, Mar 10, 2028, 3:00 PM.',
    );
    expect(footer('Europe/Lisbon', 'ja')).toContain('(西ヨーロッパ時間)');
    // Lord Howe Island is at UTC+11 in March, its own zone, not Australian Eastern time.
    expect(footer('Australia/Lord_Howe')).toBe(
      'All times are local time at the property (Lord Howe Time). Check-in is Fri, Mar 10, 2028, 3:00 PM.',
    );
    expect(
      snapshot(FLEX48, { timezone: 'Australia/Lord_Howe', checkIn: '2028-03-10' }).checkInAt,
    ).toBe('2028-03-10T04:00:00.000Z');
    // Cancun has kept Eastern Standard Time since 2015.
    expect(footer('America/Cancun')).toContain('(Eastern Standard Time)');
  });

  it('names a window by its local deadline alone, never as hours before check-in', () => {
    const policy = snapshot([{ hoursBeforeCheckIn: 336, chargeBasisPoints: 0 }]);
    const deadline = new Date('2028-02-16T15:00:00+09:00');
    for (const locale of LOCALES) {
      const text = render(policy, locale);
      expect(text).toContain(formatDateTime(deadline, 'Asia/Tokyo', i18n.policyLocale(locale)));
      expect(text).not.toContain('336');
    }
  });

  it("gives deadlines on the property's calendar, whatever the server's zone", () => {
    // 36 hours before 15:00 on 1 March in Tokyo is 03:00 on 29 February (18:00 UTC on the 28th).
    const policy = snapshot([{ hoursBeforeCheckIn: 36, chargeBasisPoints: 0 }]);
    const texts = ['America/Los_Angeles', 'UTC', 'Asia/Tokyo'].map((zone) => {
      process.env.TZ = zone;
      return render(policy, 'en');
    });
    expect(texts[0]).toContain('until Tue, Feb 29, 2028, 3:00 AM.');
    expect(texts[0]).not.toContain('Feb 28');
    expect(new Set(texts).size).toBe(1);
  });

  it('merges windows with the same charge and folds 100% windows into the last sentence', () => {
    const text = render(
      snapshot([
        { hoursBeforeCheckIn: 72, chargeBasisPoints: 0 },
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
        { hoursBeforeCheckIn: 24, chargeBasisPoints: 10_000 },
      ]),
      'en',
    );
    expect(text).toBe(
      [
        'Free cancellation until Mon, Feb 28, 2028, 3:00 PM.',
        'After Mon, Feb 28, 2028, 3:00 PM, cancelling or not showing up costs 100% of the total price.',
        'All times are local time at the property (Japan Standard Time). Check-in is Wed, Mar 1, 2028, 3:00 PM.',
      ].join('\n'),
    );
  });

  it('starts with the charge when the first window is not free, and writes fractional percents', () => {
    const text = render(
      snapshot([
        { hoursBeforeCheckIn: 72, chargeBasisPoints: 2_550 },
        { hoursBeforeCheckIn: 1, chargeBasisPoints: 3_333 },
        { hoursBeforeCheckIn: 0, chargeBasisPoints: 5_005 },
      ]),
      'en',
    ).split('\n');
    expect(text[0]).toBe(
      'Until Sun, Feb 27, 2028, 3:00 PM, cancelling costs 25.5% of the total price.',
    );
    expect(text[1]).toBe(
      'After Sun, Feb 27, 2028, 3:00 PM and until Wed, Mar 1, 2028, 2:00 PM, cancelling costs 33.33% of the total price.',
    );
    expect(text[2]).toBe(
      'After Wed, Mar 1, 2028, 2:00 PM and until Wed, Mar 1, 2028, 3:00 PM, cancelling costs 50.05% of the total price.',
    );
    expect(text[3]).toBe(
      'After Wed, Mar 1, 2028, 3:00 PM, cancelling or not showing up costs 100% of the total price.',
    );
  });

  it('writes the charge as the language writes a percent', () => {
    const site = createI18n({
      locales: ['fr', 'tr', 'en'],
      defaultLocale: 'en',
      messages: {
        fr: {
          policy: whole({
            charge: "Jusqu'au {until}, l'annulation coûte {percent} du prix total.",
          }),
        },
        tr: {
          policy: whole({
            charge: '{until} tarihine kadar iptal ücreti toplam fiyatın {percent} kadarıdır.',
          }),
        },
      },
    });
    const policy = snapshot([{ hoursBeforeCheckIn: 24, chargeBasisPoints: 3_333 }]);
    const first = (locale: string) => renderPolicyText(policy, locale, site).split('\n')[0];
    expect(first('fr')).toContain('coûte 33,33\u00a0% du prix');
    expect(first('tr')).toContain('fiyatın %33,33 kadarıdır');
    expect(first('en')).toContain('costs 33.33% of the total price');
  });

  it('writes small percents with their leading zero', () => {
    expect(render(snapshot([{ hoursBeforeCheckIn: 24, chargeBasisPoints: 5 }]), 'en')).toContain(
      'costs 0.05% of the total price',
    );
    expect(render(snapshot([{ hoursBeforeCheckIn: 24, chargeBasisPoints: 50 }]), 'ko')).toContain(
      '0.5%',
    );
  });

  it('says a non-refundable rate always costs 100%', () => {
    const policy = snapshot([], { refundable: false });
    expect(render(policy, 'en')).toBe(
      [
        'This rate is non-refundable: cancelling at any time, or not showing up, costs 100% of the total price.',
        'All times are local time at the property (Japan Standard Time). Check-in is Wed, Mar 1, 2028, 3:00 PM.',
      ].join('\n'),
    );
    for (const locale of LOCALES) {
      expect(render(policy, locale)).not.toBe(render(snapshot([]), locale));
    }
  });

  it('says a refundable policy without windows costs 100% at any time', () => {
    expect(render(snapshot([]), 'en').split('\n')[0]).toBe(
      'Cancelling at any time, or not showing up, costs 100% of the total price.',
    );
  });

  it('renders the longest window validation allows', () => {
    expect(
      render(snapshot([{ hoursBeforeCheckIn: 87_600, chargeBasisPoints: 0 }]), 'en'),
    ).toContain('Free cancellation until Sun, Mar 4, 2018, 3:00 PM.');
  });

  it('treats a stored snapshot that is not valid as a server fault, not a guest error', () => {
    const broken = {
      ...snapshot(),
      rules: [
        { hoursBeforeCheckIn: 72, chargeBasisPoints: 5_000 },
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
      ],
    };
    let error: unknown;
    try {
      render(broken, 'en');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(RangeError);
    expect((error as Error).cause).toBeInstanceOf(HotelError);
    expect(() => render({ ...snapshot(), checkInAt: 'later' }, 'en')).toThrow(RangeError);
    expect(() => render({ ...snapshot(), timezone: 'Mars/Olympus' }, 'en')).toThrow(RangeError);
  });
});
