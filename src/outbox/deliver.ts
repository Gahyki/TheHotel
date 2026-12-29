import { notImplemented } from '../core/errors.ts';
import type { DeliverOptions, DeliverResult, DeliveryDeps } from './types.ts';

/**
 * Claims due pending messages (FOR NO KEY UPDATE SKIP LOCKED, so several workers can run; a claim
 * older than a few minutes is taken again), renders and sends each, marks it sent, or schedules a
 * retry with backoff until maxAttempts, then failed. Status changes are compare-and-set.
 */
export async function deliverPendingMessages(
  _deps: DeliveryDeps,
  _options?: DeliverOptions,
): Promise<DeliverResult> {
  return notImplemented('deliverPendingMessages');
}
