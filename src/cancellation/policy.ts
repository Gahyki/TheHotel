import { type FieldIssue, HotelError } from '../core/errors.ts';
import { isMoney } from '../core/money.ts';
import type {
  CancellationRule,
  IsoDate,
  LocalTime,
  Money,
  PolicySnapshot,
  TimeZone,
} from '../core/types.ts';
import { localToInstant, parseIsoDate, parseTimeZone } from '../dates/calendar.ts';
import type { CancellationEvaluation } from './types.ts';

const HOUR_MS = 3_600_000;
export const FULL_CHARGE = 10_000;
// Ten years: every deadline of a bookable stay stays a renderable date.
const MAX_WINDOW_HOURS = 87_600;

function invalidRules(issues: FieldIssue[], message: string): HotelError {
  return new HotelError('CANCELLATION_RULES_INVALID', message, { issues });
}

/**
 * Throws CANCELLATION_RULES_INVALID unless hours are distinct integers in 0..87600 (ten years),
 * charges are integers in 0..10000, and, sorted largest hours first, the charge never falls
 * (cancelling later never costs less). Returns them sorted, largest hours first.
 */
export function validateCancellationRules(rules: readonly CancellationRule[]): CancellationRule[] {
  if (!Array.isArray(rules)) {
    throw invalidRules([{ path: 'rules', code: 'CANCELLATION_RULES_INVALID' }], 'Not a list');
  }
  const issues: FieldIssue[] = [];
  const seen = new Set<unknown>();
  const entries = rules.map((rule: Partial<CancellationRule> | null, index) => {
    const hours = rule?.hoursBeforeCheckIn;
    const charge = rule?.chargeBasisPoints;
    if (
      !Number.isInteger(hours) ||
      (hours as number) < 0 ||
      (hours as number) > MAX_WINDOW_HOURS ||
      seen.has(hours)
    ) {
      issues.push({
        path: `rules.${index}.hoursBeforeCheckIn`,
        code: 'CANCELLATION_RULES_INVALID',
      });
    }
    if (!Number.isInteger(charge) || (charge as number) < 0 || (charge as number) > FULL_CHARGE) {
      issues.push({ path: `rules.${index}.chargeBasisPoints`, code: 'CANCELLATION_RULES_INVALID' });
    }
    seen.add(hours);
    return {
      index,
      rule: { hoursBeforeCheckIn: hours as number, chargeBasisPoints: charge as number },
    };
  });
  if (issues.length > 0) throw invalidRules(issues, 'Invalid cancellation rules');
  entries.sort((a, b) => b.rule.hoursBeforeCheckIn - a.rule.hoursBeforeCheckIn);
  entries.forEach((entry, position) => {
    const earlier = entries[position - 1];
    if (earlier && entry.rule.chargeBasisPoints < earlier.rule.chargeBasisPoints) {
      issues.push({
        path: `rules.${entry.index}.chargeBasisPoints`,
        code: 'CANCELLATION_RULES_INVALID',
      });
    }
  });
  if (issues.length > 0) {
    throw invalidRules(issues, 'A cancellation closer to check-in must never cost less');
  }
  return entries.map((entry) => entry.rule);
}

/**
 * Rules are validated and sorted; a non-refundable rate has none (CANCELLATION_RULES_INVALID
 * otherwise). checkInAt is the check-in time on the check-in date in the property's zone, by
 * localToInstant's rule on a day the clocks change.
 */
export function buildPolicySnapshot(input: {
  refundable: boolean;
  policyCode: string | null;
  rules: readonly CancellationRule[];
  timezone: TimeZone;
  checkIn: IsoDate;
  checkInTime: LocalTime;
}): PolicySnapshot {
  const checkIn = parseIsoDate(input.checkIn, 'checkIn');
  const timezone = parseTimeZone(input.timezone);
  const checkInAt = localToInstant(checkIn, input.checkInTime, timezone);
  if (!input.refundable && input.rules.length > 0) {
    throw invalidRules(
      [{ path: 'rules', code: 'CANCELLATION_RULES_INVALID' }],
      'A non-refundable rate has no cancellation windows',
    );
  }
  return {
    version: 1,
    refundable: input.refundable,
    policyCode: input.policyCode,
    rules: input.refundable ? validateCancellationRules(input.rules) : [],
    timezone,
    checkIn,
    checkInTime: input.checkInTime,
    checkInAt: checkInAt.toISOString(),
  };
}

/** The instant `hours` before check-in; RangeError when the snapshot's checkInAt is not one. */
export function instantBeforeCheckIn(snapshot: PolicySnapshot, hours: number): Date {
  const checkInMs = new Date(snapshot.checkInAt).getTime();
  if (Number.isNaN(checkInMs)) {
    throw new RangeError(`snapshot has no valid checkInAt: ${snapshot.checkInAt}`);
  }
  return new Date(checkInMs - hours * HOUR_MS);
}

/**
 * The charge for cancelling at `at`, against the stored snapshot: the hours left are the real
 * hours from `at` to its checkInAt instant, so neither the guest's zone nor the server's enters, and
 * across a clock change "48 hours before" is 48 elapsed hours (one more or less on the wall clock).
 * Picks the rule with the largest hoursBeforeCheckIn that is <= the hours left; none applies means
 * 100%. Non-refundable snapshots always charge 100%. fee = min(floor(total * bp / 10000), paid)
 * and refund = paid - fee, so refund + fee = paid and neither is negative (minor units of the
 * booking's currency). freeCancellation means the policy charge is 0, whatever was paid.
 */
export function evaluateCancellation(
  snapshot: PolicySnapshot,
  input: { at: Date; total: Money; paid: Money },
): CancellationEvaluation {
  const atMs = input.at.getTime();
  if (Number.isNaN(atMs)) throw new RangeError('at is not a valid instant');
  if (!isMoney(input.total) || !isMoney(input.paid)) {
    throw new RangeError('total and paid must be amounts in minor units');
  }
  const leftMs = instantBeforeCheckIn(snapshot, 0).getTime() - atMs;
  let ruleIndex: number | null = null;
  let chargeBasisPoints = FULL_CHARGE;
  let windowHours = -1;
  for (const [index, rule] of (snapshot.refundable ? snapshot.rules : []).entries()) {
    if (rule.hoursBeforeCheckIn * HOUR_MS <= leftMs && rule.hoursBeforeCheckIn > windowHours) {
      windowHours = rule.hoursBeforeCheckIn;
      ruleIndex = index;
      chargeBasisPoints = rule.chargeBasisPoints;
    }
  }
  const policyFee = Number((BigInt(input.total) * BigInt(chargeBasisPoints)) / 10_000n);
  const fee = Math.min(policyFee, input.paid);
  return {
    hoursBeforeCheckIn: leftMs / HOUR_MS,
    ruleIndex,
    chargeBasisPoints,
    fee,
    refund: input.paid - fee,
    freeCancellation: chargeBasisPoints === 0,
  };
}

/** The last instant a guest can cancel for free (the smallest free window's start), or null if never free. */
export function freeCancellationDeadline(snapshot: PolicySnapshot): Date | null {
  if (!snapshot.refundable) return null;
  const free = snapshot.rules.filter((rule) => rule.chargeBasisPoints === 0);
  if (free.length === 0) return null;
  const hours = Math.min(...free.map((rule) => rule.hoursBeforeCheckIn));
  return instantBeforeCheckIn(snapshot, hours);
}
