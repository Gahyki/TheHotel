import { notImplemented } from '../core/errors.ts';
import type { CancellationRule, IsoDate, LocalTime, PolicySnapshot, Yen } from '../core/types.ts';
import type { CancellationEvaluation } from './types.ts';

/**
 * Throws CANCELLATION_RULES_INVALID unless hours are distinct non-negative integers, charges are
 * integers in 0..10000, and, sorted largest hours first, the charge never falls (cancelling later
 * never costs less). Returns them sorted, largest hours first.
 */
export function validateCancellationRules(_rules: readonly CancellationRule[]): CancellationRule[] {
  return notImplemented('validateCancellationRules');
}

export function buildPolicySnapshot(_input: {
  refundable: boolean;
  policyCode: string | null;
  rules: readonly CancellationRule[];
  checkIn: IsoDate;
  checkInTime: LocalTime;
}): PolicySnapshot {
  return notImplemented('buildPolicySnapshot');
}

/**
 * The charge for cancelling at `at`, measured in Asia/Tokyo against the stored snapshot.
 * Picks the rule with the largest hoursBeforeCheckIn that is <= the hours left; none applies means 100%.
 * Non-refundable snapshots always charge 100%. feeYen = min(floor(totalYen * bp / 10000), paidYen)
 * and refundYen = paidYen - feeYen, so refund + fee = paid and neither is negative.
 */
export function evaluateCancellation(
  _snapshot: PolicySnapshot,
  _input: { at: Date; totalYen: Yen; paidYen: Yen },
): CancellationEvaluation {
  return notImplemented('evaluateCancellation');
}

/** The last instant a guest can cancel for free (the smallest free window's start), or null if never free. */
export function freeCancellationDeadline(_snapshot: PolicySnapshot): Date | null {
  return notImplemented('freeCancellationDeadline');
}
