import { afterEach, describe, expect, it } from 'vitest';
import { buildPolicySnapshot } from '../cancellation/policy.ts';
import { HotelError } from '../core/errors.ts';
import {
  type CancellationRule,
  type IsoDate,
  LOCALES,
  type Locale,
  type PolicySnapshot,
} from '../core/types.ts';
import { formatHotelDateTime } from './format.ts';
import { renderPolicyText } from './policy-text.ts';

const FLEX48: CancellationRule[] = [
  { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
  { hoursBeforeCheckIn: 24, chargeBasisPoints: 5_000 },
];

function snapshot(rules: readonly CancellationRule[] = FLEX48, refundable = true): PolicySnapshot {
  return buildPolicySnapshot({
    refundable,
    policyCode: refundable ? 'flex48' : null,
    rules,
    checkIn: '2028-03-01' as IsoDate,
    checkInTime: '15:00',
  });
}

describe('renderPolicyText', () => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it('states each window with its JST deadline, in English', () => {
    expect(renderPolicyText(snapshot(), 'en')).toBe(
      [
        'Free cancellation until Mon, Feb 28, 2028, 15:00 JST.',
        'After Mon, Feb 28, 2028, 15:00 JST and until Tue, Feb 29, 2028, 15:00 JST, cancelling costs 50% of the total price.',
        'After Tue, Feb 29, 2028, 15:00 JST, cancelling or not showing up costs 100% of the total price.',
        'All times are Japan Standard Time (JST, Asia/Tokyo). Check-in is Wed, Mar 1, 2028, 15:00 JST.',
      ].join('\n'),
    );
  });

  it('states the same policy in Japanese', () => {
    expect(renderPolicyText(snapshot(), 'ja')).toBe(
      [
        '2028年2月28日(月) 15:00 JSTまでは無料でキャンセルできます。',
        '2028年2月28日(月) 15:00 JSTを過ぎてから2028年2月29日(火) 15:00 JSTまでのキャンセル料は合計金額の50%です。',
        '2028年2月29日(火) 15:00 JSTを過ぎてからのキャンセル、および無断不泊(ノーショー)の場合は、合計金額の100%を申し受けます。',
        '時刻はすべて日本時間(JST、Asia/Tokyo)です。チェックインは2028年3月1日(水) 15:00 JSTです。',
      ].join('\n'),
    );
  });

  it('names both deadlines and the charge in every locale', () => {
    const policy = snapshot();
    const free = new Date('2028-02-28T15:00:00+09:00');
    const half = new Date('2028-02-29T15:00:00+09:00');
    for (const locale of LOCALES) {
      const text = renderPolicyText(policy, locale);
      expect(text).toContain(formatHotelDateTime(free, locale));
      expect(text).toContain(formatHotelDateTime(half, locale));
      expect(text).toContain('50%');
      expect(text).toContain('100%');
      expect(text).toContain('Asia/Tokyo');
      expect(text.split('\n')).toHaveLength(4);
    }
  });

  it('names a window by its JST deadline alone, never as hours before check-in', () => {
    const policy = snapshot([{ hoursBeforeCheckIn: 336, chargeBasisPoints: 0 }]);
    const deadline = new Date('2028-02-16T15:00:00+09:00');
    for (const locale of LOCALES) {
      const text = renderPolicyText(policy, locale);
      expect(text).toContain(formatHotelDateTime(deadline, locale));
      expect(text).not.toContain('336');
    }
  });

  it('gives deadlines on the JST calendar, whatever the local zone', () => {
    // 36 hours before 15:00 JST on 1 March is 03:00 JST on 29 February (18:00 UTC on the 28th).
    const policy = snapshot([{ hoursBeforeCheckIn: 36, chargeBasisPoints: 0 }]);
    const texts = ['America/Los_Angeles', 'UTC', 'Asia/Tokyo'].map((zone) => {
      process.env.TZ = zone;
      return renderPolicyText(policy, 'en');
    });
    expect(texts[0]).toContain('until Tue, Feb 29, 2028, 03:00 JST.');
    expect(texts[0]).not.toContain('Feb 28');
    expect(new Set(texts).size).toBe(1);
  });

  it('merges windows with the same charge and folds 100% windows into the last sentence', () => {
    const text = renderPolicyText(
      snapshot([
        { hoursBeforeCheckIn: 72, chargeBasisPoints: 0 },
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
        { hoursBeforeCheckIn: 24, chargeBasisPoints: 10_000 },
      ]),
      'en',
    );
    expect(text).toBe(
      [
        'Free cancellation until Mon, Feb 28, 2028, 15:00 JST.',
        'After Mon, Feb 28, 2028, 15:00 JST, cancelling or not showing up costs 100% of the total price.',
        'All times are Japan Standard Time (JST, Asia/Tokyo). Check-in is Wed, Mar 1, 2028, 15:00 JST.',
      ].join('\n'),
    );
  });

  it('starts with the charge when the first window is not free, and writes fractional percents', () => {
    const text = renderPolicyText(
      snapshot([
        { hoursBeforeCheckIn: 72, chargeBasisPoints: 2_550 },
        { hoursBeforeCheckIn: 1, chargeBasisPoints: 3_333 },
        { hoursBeforeCheckIn: 0, chargeBasisPoints: 5_005 },
      ]),
      'en',
    ).split('\n');
    expect(text[0]).toBe(
      'Until Sun, Feb 27, 2028, 15:00 JST, cancelling costs 25.5% of the total price.',
    );
    expect(text[1]).toBe(
      'After Sun, Feb 27, 2028, 15:00 JST and until Wed, Mar 1, 2028, 14:00 JST, cancelling costs 33.33% of the total price.',
    );
    expect(text[2]).toBe(
      'After Wed, Mar 1, 2028, 14:00 JST and until Wed, Mar 1, 2028, 15:00 JST, cancelling costs 50.05% of the total price.',
    );
    expect(text[3]).toBe(
      'After Wed, Mar 1, 2028, 15:00 JST, cancelling or not showing up costs 100% of the total price.',
    );
  });

  it('writes small percents with their leading zero', () => {
    const text = renderPolicyText(
      snapshot([{ hoursBeforeCheckIn: 24, chargeBasisPoints: 5 }]),
      'en',
    );
    expect(text).toContain('costs 0.05% of the total price');
    const tenth = renderPolicyText(
      snapshot([{ hoursBeforeCheckIn: 24, chargeBasisPoints: 50 }]),
      'ko',
    );
    expect(tenth).toContain('0.5%');
  });

  it('says a non-refundable rate always costs 100%', () => {
    const policy = snapshot([], false);
    expect(renderPolicyText(policy, 'en')).toBe(
      [
        'This rate is non-refundable: cancelling at any time, or not showing up, costs 100% of the total price.',
        'All times are Japan Standard Time (JST, Asia/Tokyo). Check-in is Wed, Mar 1, 2028, 15:00 JST.',
      ].join('\n'),
    );
    for (const locale of LOCALES) {
      expect(renderPolicyText(policy, locale)).not.toBe(renderPolicyText(snapshot([]), locale));
    }
  });

  it('says a refundable policy without windows costs 100% at any time', () => {
    expect(renderPolicyText(snapshot([]), 'en').split('\n')[0]).toBe(
      'Cancelling at any time, or not showing up, costs 100% of the total price.',
    );
  });

  it('renders the longest window validation allows', () => {
    expect(
      renderPolicyText(snapshot([{ hoursBeforeCheckIn: 87_600, chargeBasisPoints: 0 }]), 'en'),
    ).toContain('Free cancellation until Sun, Mar 4, 2018, 15:00 JST.');
  });

  it('falls back to English for a locale it does not know', () => {
    for (const locale of ['fr', 'toString'] as unknown as Locale[]) {
      expect(renderPolicyText(snapshot(), locale)).toBe(renderPolicyText(snapshot(), 'en'));
    }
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
      renderPolicyText(broken, 'en');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(RangeError);
    expect((error as Error).cause).toBeInstanceOf(HotelError);
    expect(() => renderPolicyText({ ...snapshot(), checkInAt: 'later' }, 'en')).toThrow(RangeError);
  });
});
