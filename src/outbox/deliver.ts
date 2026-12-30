import { and, or } from '@prisma/orm-postgres/orm-client';
import { type FieldIssue, validationError } from '../core/errors.ts';
import { isUuid } from '../search/views.ts';
import type {
  BookingMessagePayload,
  DeliverOptions,
  DeliverResult,
  DeliveryDeps,
  OutboundMessageView,
} from './types.ts';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_DELAY_MINUTES = 5;
const MAX_RETRY_DELAY_MINUTES = 24 * 60;
/** A 'sending' claim older than this belongs to a worker that stopped; another may take it. */
export const STALE_CLAIM_MINUTES = 15;
const MAX_ERROR_LENGTH = 500;

/**
 * Claims due pending messages (FOR NO KEY UPDATE SKIP LOCKED, so several workers can run; a claim
 * older than STALE_CLAIM_MINUTES is taken again), renders and sends each, marks it sent, or schedules
 * a retry with backoff until maxAttempts, then failed. Right before each send the claim is renewed,
 * and a message whose claim another worker took is skipped. Every write after the claim is
 * compare-and-set on the claim's attempt count.
 */
export async function deliverPendingMessages(
  deps: DeliveryDeps,
  options: DeliverOptions = {},
): Promise<DeliverResult> {
  const limit = options.limit ?? DEFAULT_LIMIT;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryDelayMinutes = options.retryDelayMinutes ?? DEFAULT_RETRY_DELAY_MINUTES;
  const { bookingId } = options;
  const issues: FieldIssue[] = [];
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    issues.push({ path: 'limit', code: 'VALIDATION_FAILED' });
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    issues.push({ path: 'maxAttempts', code: 'VALIDATION_FAILED' });
  }
  if (!(retryDelayMinutes > 0))
    issues.push({ path: 'retryDelayMinutes', code: 'VALIDATION_FAILED' });
  if (bookingId !== undefined && !isUuid(bookingId)) {
    issues.push({ path: 'bookingId', code: 'VALIDATION_FAILED' });
  }
  if (issues.length > 0) throw validationError(issues);

  const result: DeliverResult = { sent: 0, retried: 0, failed: 0 };
  const claimed = await claim(deps, { limit, bookingId, maxAttempts });
  result.failed += claimed.exhausted;
  const orm = deps.db.orm.public;
  for (const message of claimed.messages) {
    // The claim's attempts value is the token: a later reclaim raises it, so this worker's write misses.
    const mine = orm.OutboundMessage.where({
      id: message.id,
      status: 'sending',
      attempts: message.attempts,
    });
    try {
      const email = await deps.render(message);
      if ((await mine.updateAndCount({ claimedAt: deps.clock.now() })) === 0) continue;
      await deps.transport.send(email);
      if (
        (await mine.updateAndCount({ status: 'sent', sentAt: deps.clock.now(), lastError: null })) >
        0
      ) {
        result.sent += 1;
      }
    } catch (error) {
      const lastError = describeError(error);
      if (message.attempts >= maxAttempts) {
        if ((await mine.updateAndCount({ status: 'failed', lastError })) > 0) result.failed += 1;
        continue;
      }
      const delay = Math.min(
        retryDelayMinutes * 2 ** (message.attempts - 1),
        MAX_RETRY_DELAY_MINUTES,
      );
      const availableAt = new Date(deps.clock.now().getTime() + delay * 60_000);
      if (
        (await mine.updateAndCount({
          status: 'pending',
          availableAt,
          claimedAt: null,
          lastError,
        })) > 0
      ) {
        result.retried += 1;
      }
    }
  }
  return result;
}

/**
 * One short transaction: lock due pending rows and stale 'sending' rows, skipping rows another
 * worker holds, and mark them 'sending' with attempts + 1. Stale rows already at maxAttempts fail.
 */
async function claim(
  deps: DeliveryDeps,
  input: { limit: number; bookingId: string | undefined; maxAttempts: number },
): Promise<{ messages: OutboundMessageView[]; exhausted: number }> {
  const now = deps.clock.now();
  const staleBefore = new Date(now.getTime() - STALE_CLAIM_MINUTES * 60_000);
  const { bookingId } = input;
  return deps.db.transaction(async (tx) => {
    const orm = tx.orm.public;
    const rows = await orm.OutboundMessage.where((m) =>
      or(
        and(m.status.eq('pending'), m.availableAt.lte(now)),
        and(m.status.eq('sending'), m.claimedAt.lte(staleBefore)),
      ),
    )
      .with((q) => bookingId !== undefined && q.where({ bookingId }))
      .orderBy([(m) => m.availableAt.asc(), (m) => m.id.asc()])
      .limit(input.limit)
      .forNoKeyUpdate({ skipLocked: true })
      .all();
    const exhausted = rows.filter(
      (row) => row.attempts >= input.maxAttempts && row.status === 'sending',
    );
    const ready = rows.filter((row) => !exhausted.includes(row));
    if (exhausted.length > 0) {
      const ids = exhausted.map((row) => row.id);
      await orm.OutboundMessage.where((m) => m.id.in(ids)).updateAndCount({
        status: 'failed',
        lastError: 'Delivery did not finish',
      });
    }
    if (ready.length > 0) {
      const ids = ready.map((row) => row.id);
      await orm.OutboundMessage.where((m) => m.id.in(ids)).updateAndCount((m, { fns }) => ({
        status: 'sending',
        claimedAt: now,
        attempts: fns.raw`${m.attempts} + 1`.returns('pg/int4@1'),
      }));
    }
    const messages = ready.map(
      (row): OutboundMessageView => ({
        id: row.id,
        kind: row.kind,
        status: 'sending',
        locale: row.locale,
        toEmail: row.toEmail ?? '',
        bookingId: row.bookingId,
        payload: row.payload as unknown as BookingMessagePayload,
        attempts: row.attempts + 1,
        availableAt: row.availableAt,
        createdAt: row.createdAt,
      }),
    );
    return { messages, exhausted: exhausted.length };
  });
}

/** The error for staff, without email addresses, which a transport may put in its messages. */
function describeError(error: unknown): string {
  const text =
    error instanceof Error ? `${error.name}: ${error.message}` : `Error: ${String(error)}`;
  return text.replace(/[^\s@<>()"']+@[^\s@<>()"']+/g, '[email]').slice(0, MAX_ERROR_LENGTH);
}
