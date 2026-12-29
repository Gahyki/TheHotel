import { notImplemented } from '../core/errors.ts';
import type { CancellationRule, IsoDate, LocalTime, PolicySnapshot, Yen } from '../core/types.ts';
import type { CancellationEvaluation } from './types.ts';

/** Throws CANCELLATION_RULES_INVALID unless rules have distinct non-negative hours and charges in 0..10000. Returns them sorted, largest hours first. */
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
 * Non-refundable snapshots always charge 100%.
 */
export function evaluateCancellation(
  _snapshot: PolicySnapshot,
  _input: { at: Date; totalYen: Yen; paidYen: Yen },
): CancellationEvaluation {
  return notImplemented('evaluateCancellation');
}

/** The last instant a guest can cancel for free, or null if never free. */
export function freeCancellationDeadline(_snapshot: PolicySnapshot): Date | null {
  return notImplemented('freeCancellationDeadline');
}
