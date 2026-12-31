import { expect, it } from 'vitest';
import { resolveSettings } from './settings.ts';
import { DEFAULT_GUEST_NAME_RULES } from './types.ts';

const site = { paymentMethods: ['card'] };

it('refuses a stale time longer than the payment grace', () => {
  expect(() => resolveSettings({ ...site, paymentAttemptStaleSeconds: 301 })).toThrow(
    /paymentGraceSeconds/,
  );
  expect(() =>
    resolveSettings({ ...site, paymentAttemptStaleSeconds: 900, paymentGraceSeconds: 60 }),
  ).toThrow(/paymentGraceSeconds/);
  expect(resolveSettings({ ...site, paymentAttemptStaleSeconds: 300 }).paymentGraceSeconds).toBe(
    300,
  );
});

it("needs the site's payment method ids, each an id and listed once", () => {
  expect(() => resolveSettings()).toThrow(/paymentMethods must list/);
  expect(() => resolveSettings({ paymentMethods: [] })).toThrow(/paymentMethods must list/);
  for (const bad of [['Card'], ['card', ''], ['1card'], ['a'.repeat(33)], 'card' as never]) {
    expect(() => resolveSettings({ paymentMethods: bad })).toThrow(/paymentMethods must be ids/);
  }
  expect(() => resolveSettings({ paymentMethods: ['card', 'card'] })).toThrow(/duplicates/);
  expect(resolveSettings({ paymentMethods: ['card', 'bank_transfer'] }).paymentMethods).toEqual([
    'card',
    'bank_transfer',
  ]);
});

it('takes guest name rules, filling what is left out from the defaults', () => {
  expect(resolveSettings(site).guestNames).toEqual(DEFAULT_GUEST_NAME_RULES);
  expect(
    resolveSettings({ ...site, guestNames: { latinForm: 'required' } as never }).guestNames,
  ).toEqual({ latinForm: 'required', familyName: 'required' });
  expect(() => resolveSettings({ ...site, guestNames: { latinForm: 'always' } as never })).toThrow(
    /guestNames.latinForm/,
  );
  expect(() => resolveSettings({ ...site, guestNames: { familyName: 'never' } as never })).toThrow(
    /guestNames.familyName/,
  );
});

it('takes a property address formatter, or none', () => {
  expect(resolveSettings(site).formatPropertyAddress).toBeNull();
  const format = () => 'one line';
  expect(resolveSettings({ ...site, formatPropertyAddress: format }).formatPropertyAddress).toBe(
    format,
  );
  expect(() => resolveSettings({ ...site, formatPropertyAddress: 'x' as never })).toThrow(
    /formatPropertyAddress/,
  );
});

it('takes a payment description hook, or none', () => {
  expect(resolveSettings(site).paymentDescription).toBeNull();
  const describe = () => 'stay';
  expect(resolveSettings({ ...site, paymentDescription: describe }).paymentDescription).toBe(
    describe,
  );
  expect(() => resolveSettings({ ...site, paymentDescription: 'stay' as never })).toThrow(
    /paymentDescription must be a function or null/,
  );
});

it('keeps the default of a setting given as undefined', () => {
  const settings = resolveSettings({
    ...site,
    maxActiveHoldsPerClient: undefined,
    maxRoomsPerHold: undefined,
    holdMinutes: undefined,
    formatPropertyAddress: undefined,
  });
  expect(settings).toMatchObject({
    maxActiveHoldsPerClient: 3,
    maxRoomsPerHold: 4,
    holdMinutes: 15,
    formatPropertyAddress: null,
  });
});

it('refuses a count that is not a safe integer of at least its minimum, at startup', () => {
  const counts = [
    'holdMinutes',
    'maxRoomsPerHold',
    'maxActiveHoldsPerClient',
    'maxPaymentDeclines',
    'paymentAttemptStaleSeconds',
    'maxStayNights',
  ] as const;
  for (const name of counts) {
    for (const bad of [0, -1, 1.5, '15', Number.NaN, Number.POSITIVE_INFINITY, null]) {
      expect(() => resolveSettings({ ...site, [name]: bad as never }), `${name} ${bad}`).toThrow(
        new RegExp(`${name} must be an integer of at least 1`),
      );
    }
    expect(resolveSettings({ ...site, [name]: 1 })[name]).toBe(1);
  }
  for (const bad of [0, 1.5, '300']) {
    expect(() => resolveSettings({ ...site, paymentGraceSeconds: bad as never })).toThrow(
      /paymentGraceSeconds must be an integer of at least 1/,
    );
  }
  for (const name of ['bookingHorizonDays', 'scarcityThreshold'] as const) {
    for (const bad of [-1, 365.25, '540', 2 ** 53]) {
      expect(() => resolveSettings({ ...site, [name]: bad as never }), `${name} ${bad}`).toThrow(
        new RegExp(`${name} must be an integer of at least 0`),
      );
    }
    expect(resolveSettings({ ...site, [name]: 0 })[name]).toBe(0);
  }
});
