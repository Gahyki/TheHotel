import type { Yen } from '../core/types.ts';

export interface CancellationEvaluation {
  /** Hours from the cancellation instant to check-in; negative after check-in. */
  hoursBeforeCheckIn: number;
  /** Index into the snapshot's rules, or null when no window applies (charge is then 100%). */
  ruleIndex: number | null;
  chargeBasisPoints: number;
  /** Integer yen kept by the hotel. Rounded down, so rounding favours the guest. */
  feeYen: Yen;
  refundYen: Yen;
  freeCancellation: boolean;
}
