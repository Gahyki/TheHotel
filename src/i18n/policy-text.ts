import {
  FULL_CHARGE,
  instantBeforeCheckIn,
  validateCancellationRules,
} from '../cancellation/policy.ts';
import {
  type CancellationRule,
  DEFAULT_LOCALE,
  type Locale,
  type PolicySnapshot,
} from '../core/types.ts';
import { formatHotelDateTime } from './format.ts';

interface PolicyCopy {
  /** The window's end relative to check-in, e.g. "48 hours before check-in". */
  before(hours: number): string;
  free(until: string, before: string): string;
  charge(until: string, before: string, percent: string): string;
  between(from: string, until: string, before: string, percent: string): string;
  after(from: string): string;
  always: string;
  nonRefundable: string;
  footer(checkIn: string): string;
}

const COPY: Record<Locale, PolicyCopy> = {
  en: {
    before: (h) => (h === 0 ? 'at check-in' : `${h} ${h === 1 ? 'hour' : 'hours'} before check-in`),
    free: (until, before) => `Free cancellation until ${until} (${before}).`,
    charge: (until, before, pct) =>
      `Until ${until} (${before}), cancelling costs ${pct} of the total price.`,
    between: (from, until, before, pct) =>
      `After ${from} and until ${until} (${before}), cancelling costs ${pct} of the total price.`,
    after: (from) => `After ${from}, cancelling or not showing up costs 100% of the total price.`,
    always: 'Cancelling at any time, or not showing up, costs 100% of the total price.',
    nonRefundable:
      'This rate is non-refundable: cancelling at any time, or not showing up, costs 100% of the total price.',
    footer: (checkIn) =>
      `All times are Japan Standard Time (JST, Asia/Tokyo). Check-in is ${checkIn}.`,
  },
  ja: {
    before: (h) => (h === 0 ? 'チェックイン時刻' : `チェックインの${h}時間前`),
    free: (until, before) => `${until}(${before})までは無料でキャンセルできます。`,
    charge: (until, before, pct) => `${until}(${before})までのキャンセル料は合計金額の${pct}です。`,
    between: (from, until, before, pct) =>
      `${from}を過ぎてから${until}(${before})までのキャンセル料は合計金額の${pct}です。`,
    after: (from) =>
      `${from}を過ぎてからのキャンセル、および無断不泊(ノーショー)の場合は、合計金額の100%を申し受けます。`,
    always:
      'キャンセルおよび無断不泊(ノーショー)の場合は、時期にかかわらず合計金額の100%を申し受けます。',
    nonRefundable:
      'この料金プランは返金不可です。キャンセルおよび無断不泊(ノーショー)の場合は、時期にかかわらず合計金額の100%を申し受けます。',
    footer: (checkIn) =>
      `時刻はすべて日本時間(JST、Asia/Tokyo)です。チェックインは${checkIn}です。`,
  },
  'zh-CN': {
    before: (h) => (h === 0 ? '入住时间' : `入住前${h}小时`),
    free: (until, before) => `截至${until}（${before}），可免费取消。`,
    charge: (until, before, pct) => `截至${until}（${before}）取消，将收取总价的${pct}。`,
    between: (from, until, before, pct) =>
      `${from}之后至${until}（${before}）取消，将收取总价的${pct}。`,
    after: (from) => `${from}之后取消或未入住，将收取总价的100%。`,
    always: '无论何时取消或未入住，均收取总价的100%。',
    nonRefundable: '此价格方案不可退款：无论何时取消或未入住，均收取总价的100%。',
    footer: (checkIn) => `以上时间均为日本标准时间（JST，Asia/Tokyo）。入住时间为${checkIn}。`,
  },
  'zh-TW': {
    before: (h) => (h === 0 ? '入住時間' : `入住前${h}小時`),
    free: (until, before) => `截至${until}（${before}），可免費取消。`,
    charge: (until, before, pct) => `截至${until}（${before}）取消，將收取總價的${pct}。`,
    between: (from, until, before, pct) =>
      `${from}之後至${until}（${before}）取消，將收取總價的${pct}。`,
    after: (from) => `${from}之後取消或未入住，將收取總價的100%。`,
    always: '無論何時取消或未入住，均收取總價的100%。',
    nonRefundable: '此價格方案不可退款：無論何時取消或未入住，均收取總價的100%。',
    footer: (checkIn) => `以上時間均為日本標準時間（JST，Asia/Tokyo）。入住時間為${checkIn}。`,
  },
  ko: {
    before: (h) => (h === 0 ? '체크인 시각' : `체크인 ${h}시간 전`),
    free: (until, before) => `${until}(${before})까지는 무료로 취소할 수 있습니다.`,
    charge: (until, before, pct) =>
      `${until}(${before})까지 취소하면 총 금액의 ${pct}가 부과됩니다.`,
    between: (from, until, before, pct) =>
      `${from} 이후부터 ${until}(${before})까지 취소하면 총 금액의 ${pct}가 부과됩니다.`,
    after: (from) => `${from} 이후에 취소하거나 노쇼(No-show)인 경우 총 금액의 100%가 부과됩니다.`,
    always: '취소 시점과 관계없이 취소하거나 노쇼(No-show)인 경우 총 금액의 100%가 부과됩니다.',
    nonRefundable:
      '이 요금은 환불이 불가합니다. 취소 시점과 관계없이 취소하거나 노쇼(No-show)인 경우 총 금액의 100%가 부과됩니다.',
    footer: (checkIn) =>
      `모든 시간은 일본 표준시(JST, Asia/Tokyo) 기준입니다. 체크인은 ${checkIn}입니다.`,
  },
};

/** 5000 -> "50%", 3333 -> "33.33%", 2550 -> "25.5%". */
function percent(basisPoints: number): string {
  const whole = Math.floor(basisPoints / 100);
  const cents = basisPoints % 100;
  const fraction = cents === 0 ? '' : `.${String(cents).padStart(2, '0').replace(/0$/, '')}`;
  return `${whole}${fraction}%`;
}

/**
 * The exact cancellation policy text shown at review and confirmation and stored on the booking,
 * one sentence per line. States deadlines as Asia/Tokyo (JST) date and time. Windows with the same
 * charge read as one, and the windows charging 100% merge into the closing sentence. A stored
 * snapshot is never guest input, so one that is not valid throws a RangeError (a server fault).
 */
export function renderPolicyText(snapshot: PolicySnapshot, locale: Locale): string {
  const copy = Object.hasOwn(COPY, locale) ? COPY[locale] : COPY[DEFAULT_LOCALE];
  const at = (hours: number) => formatHotelDateTime(instantBeforeCheckIn(snapshot, hours), locale);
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
    windows.forEach((window, index) => {
      const until = at(window.hours);
      const before = copy.before(window.hours);
      const previous = windows[index - 1];
      if (previous) {
        lines.push(
          copy.between(at(previous.hours), until, before, percent(window.chargeBasisPoints)),
        );
      } else if (window.chargeBasisPoints === 0) {
        lines.push(copy.free(until, before));
      } else {
        lines.push(copy.charge(until, before, percent(window.chargeBasisPoints)));
      }
    });
    const last = windows.at(-1);
    lines.push(last ? copy.after(at(last.hours)) : copy.always);
  }
  lines.push(copy.footer(at(0)));
  return lines.join('\n');
}
