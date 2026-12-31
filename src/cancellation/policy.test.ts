import { afterEach, describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import type { CancellationRule, IsoDate, PolicySnapshot } from '../core/types.ts';
import {
  buildPolicySnapshot,
  evaluateCancellation,
  freeCancellationDeadline,
  validateCancellationRules,
} from './policy.ts';

const d = (value: string) => value as IsoDate;
const HOUR = 3_600_000;
const MINUTE = 60_000;

const FLEX48: CancellationRule[] = [
  { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
  { hoursBeforeCheckIn: 24, chargeBasisPoints: 5_000 },
];

function snapshot(
  rules: readonly CancellationRule[] = FLEX48,
  overrides: Partial<{
    refundable: boolean;
    checkIn: IsoDate;
    checkInTime: string;
    timezone: string;
  }> = {},
): PolicySnapshot {
  const refundable = overrides.refundable ?? true;
  return buildPolicySnapshot({
    refundable,
    policyCode: refundable ? 'flex48' : null,
    rules: refundable ? rules : [],
    timezone: overrides.timezone ?? 'Asia/Tokyo',
    checkIn: overrides.checkIn ?? d('2028-03-01'),
    checkInTime: overrides.checkInTime ?? '15:00',
  });
}

function thrown(fn: () => unknown): HotelError {
  try {
    fn();
  } catch (error) {
    if (error instanceof HotelError) return error;
    throw error;
  }
  throw new Error('expected a HotelError');
}

const money = { total: 100_000, paid: 100_000 };

describe('validateCancellationRules', () => {
  it('returns the rules sorted largest hours first', () => {
    expect(
      validateCancellationRules([
        { hoursBeforeCheckIn: 24, chargeBasisPoints: 5_000 },
        { hoursBeforeCheckIn: 0, chargeBasisPoints: 10_000 },
        { hoursBeforeCheckIn: 72, chargeBasisPoints: 0 },
      ]),
    ).toEqual([
      { hoursBeforeCheckIn: 72, chargeBasisPoints: 0 },
      { hoursBeforeCheckIn: 24, chargeBasisPoints: 5_000 },
      { hoursBeforeCheckIn: 0, chargeBasisPoints: 10_000 },
    ]);
    expect(validateCancellationRules([])).toEqual([]);
  });

  it('allows equal charges in neighbouring windows', () => {
    expect(
      validateCancellationRules([
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 3_000 },
        { hoursBeforeCheckIn: 72, chargeBasisPoints: 3_000 },
      ]),
    ).toHaveLength(2);
  });

  it('refuses a charge that falls as check-in gets closer', () => {
    const error = thrown(() =>
      validateCancellationRules([
        { hoursBeforeCheckIn: 72, chargeBasisPoints: 5_000 },
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
      ]),
    );
    expect(error.code).toBe('CANCELLATION_RULES_INVALID');
    expect(error.details.issues).toEqual([
      { path: 'rules.1.chargeBasisPoints', code: 'CANCELLATION_RULES_INVALID' },
    ]);
    expect(
      thrown(() =>
        validateCancellationRules([
          { hoursBeforeCheckIn: 24, chargeBasisPoints: 4_999 },
          { hoursBeforeCheckIn: 48, chargeBasisPoints: 5_000 },
        ]),
      ).details.issues,
    ).toEqual([{ path: 'rules.0.chargeBasisPoints', code: 'CANCELLATION_RULES_INVALID' }]);
  });

  it('refuses repeated, negative, fractional or more than ten years of hours', () => {
    const issues = (rules: CancellationRule[]) =>
      thrown(() => validateCancellationRules(rules)).details.issues;
    expect(
      issues([
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 5_000 },
      ]),
    ).toEqual([{ path: 'rules.1.hoursBeforeCheckIn', code: 'CANCELLATION_RULES_INVALID' }]);
    expect(issues([{ hoursBeforeCheckIn: -1, chargeBasisPoints: 0 }])).toEqual([
      { path: 'rules.0.hoursBeforeCheckIn', code: 'CANCELLATION_RULES_INVALID' },
    ]);
    expect(issues([{ hoursBeforeCheckIn: 1.5, chargeBasisPoints: 0 }])).toEqual([
      { path: 'rules.0.hoursBeforeCheckIn', code: 'CANCELLATION_RULES_INVALID' },
    ]);
    expect(issues([{ hoursBeforeCheckIn: 87_601, chargeBasisPoints: 0 }])).toEqual([
      { path: 'rules.0.hoursBeforeCheckIn', code: 'CANCELLATION_RULES_INVALID' },
    ]);
    expect(
      validateCancellationRules([{ hoursBeforeCheckIn: 87_600, chargeBasisPoints: 0 }]),
    ).toHaveLength(1);
    expect(validateCancellationRules([{ hoursBeforeCheckIn: 0, chargeBasisPoints: 0 }])).toEqual([
      { hoursBeforeCheckIn: 0, chargeBasisPoints: 0 },
    ]);
  });

  it('refuses charges outside 0..10000 or fractional, and data that is not rules', () => {
    for (const chargeBasisPoints of [-1, 10_001, 2_500.5]) {
      expect(
        thrown(() => validateCancellationRules([{ hoursBeforeCheckIn: 24, chargeBasisPoints }]))
          .details.issues,
      ).toEqual([{ path: 'rules.0.chargeBasisPoints', code: 'CANCELLATION_RULES_INVALID' }]);
    }
    expect(
      validateCancellationRules([{ hoursBeforeCheckIn: 24, chargeBasisPoints: 10_000 }]),
    ).toHaveLength(1);
    const junk = [
      null,
      { hoursBeforeCheckIn: '24', chargeBasisPoints: 0 },
    ] as unknown as CancellationRule[];
    expect(thrown(() => validateCancellationRules(junk)).code).toBe('CANCELLATION_RULES_INVALID');
    expect(
      thrown(() => validateCancellationRules('48h' as unknown as CancellationRule[])).code,
    ).toBe('CANCELLATION_RULES_INVALID');
  });
});

describe('buildPolicySnapshot', () => {
  it('stores version 1, the sorted rules, the zone and check-in as an instant in that zone', () => {
    expect(
      buildPolicySnapshot({
        refundable: true,
        policyCode: 'flex48',
        rules: [...FLEX48].reverse(),
        timezone: 'asia/tokyo',
        checkIn: d('2028-02-29'),
        checkInTime: '15:00',
      }),
    ).toEqual({
      version: 1,
      refundable: true,
      policyCode: 'flex48',
      rules: FLEX48,
      timezone: 'Asia/Tokyo',
      checkIn: '2028-02-29',
      checkInTime: '15:00',
      checkInAt: '2028-02-29T06:00:00.000Z',
    });
  });

  it('keeps no windows on a non-refundable rate and refuses windows given for one', () => {
    expect(snapshot([], { refundable: false })).toMatchObject({ refundable: false, rules: [] });
    expect(
      thrown(() =>
        buildPolicySnapshot({
          refundable: false,
          policyCode: null,
          rules: FLEX48,
          timezone: 'Asia/Tokyo',
          checkIn: d('2028-03-01'),
          checkInTime: '15:00',
        }),
      ).code,
    ).toBe('CANCELLATION_RULES_INVALID');
  });

  it('refuses invalid rules, 2027-02-29 and bad times', () => {
    expect(thrown(() => snapshot([{ hoursBeforeCheckIn: -2, chargeBasisPoints: 0 }])).code).toBe(
      'CANCELLATION_RULES_INVALID',
    );
    expect(thrown(() => snapshot(FLEX48, { checkIn: d('2027-02-29') })).code).toBe('DATE_INVALID');
    expect(thrown(() => snapshot(FLEX48, { checkInTime: '25:00' })).code).toBe('TIME_INVALID');
    expect(thrown(() => snapshot(FLEX48, { timezone: 'Mars/Olympus' })).code).toBe(
      'VALIDATION_FAILED',
    );
  });
});

describe('evaluateCancellation', () => {
  const policy = snapshot();
  const checkInAt = Date.parse('2028-03-01T15:00:00+09:00');

  it('is free at exactly 48 hours before 15:00 Tokyo check-in and 50% one minute later', () => {
    const exactly48 = evaluateCancellation(policy, {
      at: new Date('2028-02-28T15:00:00+09:00'),
      ...money,
    });
    expect(exactly48).toEqual({
      hoursBeforeCheckIn: 48,
      ruleIndex: 0,
      chargeBasisPoints: 0,
      fee: 0,
      refund: 100_000,
      freeCancellation: true,
    });
    const minuteLater = evaluateCancellation(policy, {
      at: new Date(checkInAt - 48 * HOUR + MINUTE),
      ...money,
    });
    expect(minuteLater).toMatchObject({
      ruleIndex: 1,
      chargeBasisPoints: 5_000,
      fee: 50_000,
      refund: 50_000,
      freeCancellation: false,
    });
    expect(minuteLater.hoursBeforeCheckIn).toBeCloseTo(47 + 59 / 60, 10);
  });

  it('counts 48 hours across 29 February in a leap year', () => {
    // 48 hours before 2028-03-01 15:00 in Tokyo is 2028-02-28 15:00, because 2028-02-29 exists.
    expect(
      evaluateCancellation(policy, { at: new Date('2028-02-28T15:00:00+09:00'), ...money })
        .chargeBasisPoints,
    ).toBe(0);
    const common = snapshot(FLEX48, { checkIn: d('2027-03-01') });
    expect(
      evaluateCancellation(common, { at: new Date('2027-02-27T15:00:00+09:00'), ...money })
        .chargeBasisPoints,
    ).toBe(0);
    expect(
      evaluateCancellation(common, { at: new Date('2027-02-27T15:01:00+09:00'), ...money })
        .chargeBasisPoints,
    ).toBe(5_000);
  });

  it('applies the 24-hour window at exactly 24 hours and 100% just after it', () => {
    expect(
      evaluateCancellation(policy, { at: new Date(checkInAt - 24 * HOUR), ...money }),
    ).toMatchObject({ ruleIndex: 1, chargeBasisPoints: 5_000 });
    expect(
      evaluateCancellation(policy, { at: new Date(checkInAt - 24 * HOUR + 1), ...money }),
    ).toMatchObject({ ruleIndex: null, chargeBasisPoints: 10_000, fee: 100_000, refund: 0 });
  });

  it('picks the largest window that fits, long before check-in', () => {
    expect(
      evaluateCancellation(policy, { at: new Date(checkInAt - 30 * 24 * HOUR), ...money }),
    ).toMatchObject({ ruleIndex: 0, chargeBasisPoints: 0, hoursBeforeCheckIn: 720 });
    const unsorted = {
      ...policy,
      rules: [
        { hoursBeforeCheckIn: 24, chargeBasisPoints: 5_000 },
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
      ],
    };
    expect(
      evaluateCancellation(unsorted, { at: new Date(checkInAt - 72 * HOUR), ...money }),
    ).toMatchObject({ ruleIndex: 1, chargeBasisPoints: 0 });
  });

  it('charges 100% after check-in, with negative hours left', () => {
    const late = evaluateCancellation(policy, { at: new Date(checkInAt + 2 * HOUR), ...money });
    expect(late).toMatchObject({
      hoursBeforeCheckIn: -2,
      ruleIndex: null,
      chargeBasisPoints: 10_000,
    });
    const zeroWindow = snapshot([{ hoursBeforeCheckIn: 0, chargeBasisPoints: 0 }]);
    expect(evaluateCancellation(zeroWindow, { at: new Date(checkInAt), ...money }).fee).toBe(0);
    expect(evaluateCancellation(zeroWindow, { at: new Date(checkInAt + 1), ...money }).fee).toBe(
      100_000,
    );
  });

  it('gives the same answer for one instant written in any guest zone', () => {
    const sameInstant = [
      '2028-02-28T15:00:00+09:00',
      '2028-02-28T06:00:00Z',
      '2028-02-27T22:00:00-08:00',
      '2028-02-28T20:00:00+14:00',
    ];
    for (const at of sameInstant) {
      expect(evaluateCancellation(policy, { at: new Date(at), ...money }).chargeBasisPoints).toBe(
        0,
      );
    }
    const minuteLater = [
      '2028-02-28T15:01:00+09:00',
      '2028-02-27T22:01:00-08:00',
      '2028-02-28T20:01:00+14:00',
    ];
    for (const at of minuteLater) {
      expect(evaluateCancellation(policy, { at: new Date(at), ...money }).chargeBasisPoints).toBe(
        5_000,
      );
    }
  });

  describe('with the process in another time zone', () => {
    const original = process.env.TZ;
    afterEach(() => {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    });

    it('builds the same snapshot and evaluates the same, whatever the local zone', () => {
      for (const zone of ['America/Los_Angeles', 'Pacific/Kiritimati', 'UTC']) {
        process.env.TZ = zone;
        expect(new Date('2028-02-28T00:00:00Z').getTimezoneOffset()).toBe(
          { 'America/Los_Angeles': 480, 'Pacific/Kiritimati': -840, UTC: 0 }[zone],
        );
        expect(snapshot()).toEqual(policy);
        const at48 = new Date(checkInAt - 48 * HOUR);
        expect(evaluateCancellation(snapshot(), { at: at48, ...money }).chargeBasisPoints).toBe(0);
        const at4759 = new Date(checkInAt - 48 * HOUR + MINUTE);
        expect(evaluateCancellation(snapshot(), { at: at4759, ...money }).chargeBasisPoints).toBe(
          5_000,
        );
      }
    });
  });

  it('always charges 100% on a non-refundable rate', () => {
    const nonRefundable = snapshot([], { refundable: false });
    for (const hours of [24 * 365, 72, 48, 1, 0, -5]) {
      expect(
        evaluateCancellation(nonRefundable, { at: new Date(checkInAt - hours * HOUR), ...money }),
      ).toMatchObject({
        ruleIndex: null,
        chargeBasisPoints: 10_000,
        fee: 100_000,
        refund: 0,
        freeCancellation: false,
      });
    }
    const withStrayRules = { ...nonRefundable, rules: FLEX48 };
    expect(
      evaluateCancellation(withStrayRules, { at: new Date(checkInAt - 72 * HOUR), ...money })
        .chargeBasisPoints,
    ).toBe(10_000);
  });

  it('rounds the fee down, so rounding favours the guest', () => {
    const half = { at: new Date(checkInAt - 30 * HOUR), total: 33_333, paid: 33_333 };
    expect(evaluateCancellation(policy, half)).toMatchObject({ fee: 16_666, refund: 16_667 });
    const odd = snapshot([{ hoursBeforeCheckIn: 48, chargeBasisPoints: 3_333 }]);
    expect(
      evaluateCancellation(odd, {
        at: new Date(checkInAt - 72 * HOUR),
        total: 10_001,
        paid: 10_001,
      }),
    ).toMatchObject({ fee: 3_333, refund: 6_668 });
  });

  it('never keeps more than was paid: paid = 0 and paid below the policy fee', () => {
    const at = new Date(checkInAt - 30 * HOUR);
    expect(evaluateCancellation(policy, { at, total: 100_000, paid: 0 })).toMatchObject({
      chargeBasisPoints: 5_000,
      fee: 0,
      refund: 0,
      freeCancellation: false,
    });
    expect(evaluateCancellation(policy, { at, total: 100_000, paid: 30_000 })).toMatchObject({
      fee: 30_000,
      refund: 0,
    });
    expect(evaluateCancellation(policy, { at, total: 100_000, paid: 70_000 })).toMatchObject({
      fee: 50_000,
      refund: 20_000,
    });
  });

  it('keeps refund + fee = paid with neither negative', () => {
    const policies = [policy, snapshot([], { refundable: false }), snapshot([])];
    for (const p of policies) {
      for (const hours of [100, 48, 47.99, 30, 24, 23, 0, -1]) {
        for (const total of [0, 1, 9_999, 100_001]) {
          for (const paid of [0, 1, Math.floor(total / 3), total, total + 7]) {
            const result = evaluateCancellation(p, {
              at: new Date(checkInAt - hours * HOUR),
              total,
              paid,
            });
            expect(result.fee + result.refund).toBe(paid);
            expect(result.fee).toBeGreaterThanOrEqual(0);
            expect(result.refund).toBeGreaterThanOrEqual(0);
            expect(Number.isInteger(result.fee)).toBe(true);
          }
        }
      }
    }
  });

  it('refuses invalid instants and amounts', () => {
    expect(() => evaluateCancellation(policy, { at: new Date('nope'), total: 1, paid: 1 })).toThrow(
      RangeError,
    );
    expect(() =>
      evaluateCancellation(policy, { at: new Date(checkInAt), total: 1.5, paid: 1 }),
    ).toThrow(RangeError);
    expect(() =>
      evaluateCancellation(policy, { at: new Date(checkInAt), total: 1, paid: -1 }),
    ).toThrow(RangeError);
    expect(() =>
      evaluateCancellation({ ...policy, checkInAt: 'soon' }, { at: new Date(), ...money }),
    ).toThrow(RangeError);
  });
});

describe('freeCancellationDeadline', () => {
  it('is the start of the smallest free window', () => {
    expect(freeCancellationDeadline(snapshot())?.toISOString()).toBe('2028-02-28T06:00:00.000Z');
    expect(
      freeCancellationDeadline(
        snapshot([
          { hoursBeforeCheckIn: 72, chargeBasisPoints: 0 },
          { hoursBeforeCheckIn: 36, chargeBasisPoints: 0 },
          { hoursBeforeCheckIn: 24, chargeBasisPoints: 5_000 },
        ]),
      )?.toISOString(),
    ).toBe('2028-02-28T18:00:00.000Z');
    expect(
      freeCancellationDeadline(
        snapshot([{ hoursBeforeCheckIn: 0, chargeBasisPoints: 0 }]),
      )?.toISOString(),
    ).toBe('2028-03-01T06:00:00.000Z');
  });

  it('matches evaluateCancellation at the deadline and one millisecond after', () => {
    const policy = snapshot();
    const deadline = freeCancellationDeadline(policy);
    if (!deadline) throw new Error('expected a deadline');
    expect(evaluateCancellation(policy, { at: deadline, ...money }).freeCancellation).toBe(true);
    expect(
      evaluateCancellation(policy, { at: new Date(deadline.getTime() + 1), ...money })
        .freeCancellation,
    ).toBe(false);
  });

  it('is null when cancelling is never free', () => {
    expect(freeCancellationDeadline(snapshot([], { refundable: false }))).toBeNull();
    expect(freeCancellationDeadline(snapshot([]))).toBeNull();
    expect(
      freeCancellationDeadline(snapshot([{ hoursBeforeCheckIn: 72, chargeBasisPoints: 1 }])),
    ).toBeNull();
    expect(
      freeCancellationDeadline({ ...snapshot([], { refundable: false }), rules: FLEX48 }),
    ).toBeNull();
  });
});

describe('cancellation windows in zones with clock changes and odd offsets', () => {
  it('counts the hours before a New York check-in as real hours across the spring change', () => {
    // Check-in 15:00 EDT on 13 March 2028; the clocks went forward at 02:00 on 12 March.
    const policy = snapshot(FLEX48, { checkIn: d('2028-03-13'), timezone: 'America/New_York' });
    expect(policy.checkInAt).toBe('2028-03-13T19:00:00.000Z');
    // 48 hours before is 14:00 EST on 11 March on the wall clock, not 15:00.
    const at = (iso: string) => evaluateCancellation(policy, { at: new Date(iso), ...money });
    expect(at('2028-03-11T14:00:00-05:00')).toMatchObject({ hoursBeforeCheckIn: 48, fee: 0 });
    expect(at('2028-03-11T15:00:00-05:00')).toMatchObject({ hoursBeforeCheckIn: 47, fee: 50_000 });
    expect(freeCancellationDeadline(policy)?.toISOString()).toBe('2028-03-11T19:00:00.000Z');
  });

  it('resolves a check-in time the clocks skip, and uses the odd offset of Kathmandu', () => {
    const skipped = snapshot(FLEX48, {
      checkIn: d('2028-03-26'),
      checkInTime: '01:30',
      timezone: 'Europe/London',
    });
    expect(skipped.checkInAt).toBe('2028-03-26T01:30:00.000Z');
    const kathmandu = snapshot(FLEX48, { checkIn: d('2028-02-29'), timezone: 'Asia/Kathmandu' });
    expect(kathmandu.checkInAt).toBe('2028-02-29T09:15:00.000Z');
    expect(
      evaluateCancellation(kathmandu, { at: new Date('2028-02-27T09:15:00Z'), ...money }).fee,
    ).toBe(0);
    expect(
      evaluateCancellation(kathmandu, { at: new Date('2028-02-27T09:16:00Z'), ...money }).fee,
    ).toBe(50_000);
  });
});
