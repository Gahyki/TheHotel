import {
  FULL_CHARGE,
  instantBeforeCheckIn,
  validateCancellationRules,
} from '../cancellation/policy.ts';
import type { CancellationRule, Locale, PolicySnapshot } from '../core/types.ts';
import { interpolate } from './catalog.ts';
import { formatDateTime } from './format.ts';
import type { I18n } from './i18n.ts';

/** 5000 -> "50%", 3333 -> "33.33%", 2550 -> "25.5%". */
function percent(basisPoints: number): string {
  const whole = Math.floor(basisPoints / 100);
  const cents = basisPoints % 100;
  const fraction = cents === 0 ? '' : `.${String(cents).padStart(2, '0').replace(/0$/, '')}`;
  return `${whole}${fraction}%`;
}

/**
 * The exact cancellation policy text shown at review and confirmation and stored on the booking,
 * one sentence per line, from the locale's policy copy (i18n.policyCopy) and in its language
 * (i18n.policyLocale). Each deadline is a date and time in the snapshot's own zone, and the last
 * line names the zone by its label (i18n.timeZoneLabel, which the site can set). Windows with the
 * same charge read as one, and the windows charging 100% merge into the closing sentence. A stored
 * snapshot is never guest input, so one that is not valid throws a RangeError (a server fault).
 */
export function renderPolicyText(snapshot: PolicySnapshot, locale: Locale, i18n: I18n): string {
  const copy = i18n.policyCopy(locale);
  const language = i18n.policyLocale(locale);
  const at = (hours: number) =>
    formatDateTime(instantBeforeCheckIn(snapshot, hours), snapshot.timezone, language);
  const lines: string[] = [];
  if (!snapshot.refundable) {
    lines.push(copy.nonRefundable);
  } else {
    let rules: CancellationRule[];
    try {
      rules = validateCancellationRules(snapshot.rules);
    } catch (error) {
      throw new RangeError('snapshot has invalid cancellation rules', { cause: error });
    }
    const windows: Array<{ hours: number; chargeBasisPoints: number }> = [];
    for (const rule of rules) {
      if (rule.chargeBasisPoints >= FULL_CHARGE) break;
      const last = windows.at(-1);
      if (last && last.chargeBasisPoints === rule.chargeBasisPoints) {
        last.hours = rule.hoursBeforeCheckIn;
      } else {
        windows.push({ hours: rule.hoursBeforeCheckIn, chargeBasisPoints: rule.chargeBasisPoints });
      }
    }
    // Each window by its local deadline alone: "336 hours before check-in" says nothing more.
    windows.forEach((window, index) => {
      const until = at(window.hours);
      const previous = windows[index - 1];
      const values = { until, percent: percent(window.chargeBasisPoints) };
      if (previous) {
        lines.push(interpolate(copy.between, { ...values, from: at(previous.hours) }));
      } else {
        lines.push(interpolate(window.chargeBasisPoints === 0 ? copy.free : copy.charge, values));
      }
    });
    const last = windows.at(-1);
    lines.push(last ? interpolate(copy.after, { from: at(last.hours) }) : copy.always);
  }
  lines.push(
    interpolate(copy.footer, {
      checkIn: at(0),
      zone: i18n.timeZoneLabel(snapshot.timezone, language),
    }),
  );
  return lines.join('\n');
}
