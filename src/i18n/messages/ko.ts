import type { ErrorCode } from '../../core/errors.ts';
import type { DeclineCode } from '../../payments/port.ts';
import type { PolicyCopy } from '../catalog.ts';

export const errors: Record<ErrorCode, string> = {
  VALIDATION_FAILED:
    '입력하신 정보 중 빠졌거나 올바르지 않은 항목이 있습니다. 표시된 항목을 확인해 주세요.',
  DATE_INVALID: '존재하지 않는 날짜입니다. 달력에서 날짜를 선택해 주세요.',
  TIME_INVALID: '시간 형식이 올바르지 않습니다. 24시간 형식(HH:MM)으로 입력해 주세요.',
  STAY_CHECKOUT_NOT_AFTER_CHECKIN: '체크아웃 날짜는 체크인 날짜보다 하루 이상 뒤여야 합니다.',
  STAY_IN_PAST: '체크인 날짜는 과거일 수 없습니다. 오늘(숙소 현지 시간)부터 예약할 수 있습니다.',
  STAY_TOO_LONG: '온라인으로 예약할 수 있는 숙박 일수를 넘었습니다. 숙박 일수를 줄여 주세요.',
  STAY_TOO_FAR_AHEAD: '아직 해당 날짜의 예약을 받지 않습니다. 더 가까운 날짜를 선택해 주세요.',
  OCCUPANCY_INVALID: '투숙 인원과 객실 수를 확인해 주세요.',
  NAME_INVALID: '올바른 이름을 입력해 주세요.',
  NAME_ROMANIZATION_REQUIRED: '이름을 로마자(라틴 문자)로도 입력해 주세요.',
  EMAIL_INVALID: '올바른 이메일 주소를 입력해 주세요.',
  PHONE_INVALID: '국가 번호(예: +82)를 포함한 올바른 전화번호를 입력해 주세요.',
  CANCELLATION_RULES_INVALID:
    '취소 정책이 올바르지 않습니다. 각 구간의 시간과 취소 수수료를 확인해 주세요.',
  TIER_LADDER_INVALID:
    '객실 등급 순서가 올바르지 않습니다. 최상위부터 빠짐없이 차례로 정해 주세요.',
  PROPERTY_NOT_FOUND: '해당 숙소를 찾을 수 없습니다.',
  ROOM_TYPE_NOT_FOUND: '해당 객실을 찾을 수 없습니다.',
  RATE_PLAN_NOT_FOUND: '이 요금제는 더 이상 제공되지 않습니다.',
  HOLD_NOT_FOUND: '임시로 확보한 객실을 찾을 수 없습니다. 예약을 다시 시작해 주세요.',
  BOOKING_NOT_FOUND: '해당 예약을 찾을 수 없습니다.',
  PROFILE_NOT_FOUND: '해당 투숙객 정보를 찾을 수 없습니다.',
  RATE_NOT_AVAILABLE: '선택하신 날짜 중 아직 요금이 없는 날이 있습니다. 다른 날짜를 선택해 주세요.',
  INVENTORY_UNAVAILABLE: '죄송합니다. 선택하신 날짜에는 이 객실을 더 이상 예약할 수 없습니다.',
  INVENTORY_BELOW_ALLOCATED:
    '객실 수는 그날 이미 임시 확보되었거나 예약된 객실 수보다 적을 수 없습니다.',
  HOLD_EXPIRED: '객실 임시 확보 시간이 만료되었습니다. 예약 가능 여부를 다시 확인해 주세요.',
  HOLD_NOT_ACTIVE: '이 객실 임시 확보는 이미 사용되었거나 해제되었습니다.',
  BOOKING_STATE_INVALID: '현재 상태에서는 이 예약을 변경할 수 없습니다.',
  CANCELLATION_NOT_ALLOWED: '이 예약은 더 이상 취소할 수 없습니다.',
  PAYMENT_IN_PROGRESS: '결제를 아직 처리하고 있습니다. 잠시 후 다시 확인해 주세요.',
  PAYMENT_ATTEMPTS_EXHAUSTED:
    '결제가 여러 번 완료되지 않아 객실 임시 확보가 해제되었습니다. 새로 예약해 주세요.',
  PRICE_CHANGED:
    '객실을 선택하신 후 숙박 요금이 변경되었습니다. 빈 객실을 다시 검색하여 새 요금을 확인해 주세요.',
  CONFLICT: '같은 시각에 다른 사람이 변경했습니다. 페이지를 새로 고친 후 다시 시도해 주세요.',
  PAYMENT_DECLINED: '결제가 거절되었습니다. 다른 카드나 결제 수단을 이용해 주세요.',
  PAYMENT_TIMEOUT:
    '결제 서비스가 제시간에 응답하지 않았습니다. 잠시 후 결과를 다시 확인해 주세요. 이중으로 청구되지 않습니다.',
  PAYMENT_ERROR: '결제를 처리할 수 없습니다. 다시 시도하시거나 다른 결제 수단을 이용해 주세요.',
  HOLD_LIMIT_REACHED:
    '사용 중인 연결에서 이미 여러 객실을 임시로 확보했습니다. 진행 중인 예약 중 하나를 완료 또는 해제하시거나, 몇 분 뒤 자동으로 만료될 때까지 기다려 주세요.',
  UNSUPPORTED_MEDIA_TYPE:
    '읽을 수 없는 형식으로 요청이 전송되었습니다. 페이지를 새로 고친 후 다시 시도해 주세요.',
  ADMIN_ACCESS_DENIED: '이 페이지에 접근할 권한이 없습니다.',
  INTERNAL: '시스템에 문제가 발생했습니다. 잠시 후 다시 시도해 주세요.',
};

export const declines: Record<DeclineCode, string> = {
  insufficient_funds:
    '잔액 또는 한도가 부족하여 결제가 거절되었습니다. 다른 카드나 결제 수단을 이용해 주세요.',
  card_declined: '카드가 거절되었습니다. 다른 카드나 결제 수단을 이용해 주세요.',
  expired_card: '유효 기간이 지난 카드입니다. 다른 카드를 이용해 주세요.',
  incorrect_cvc: '보안 코드(CVC)가 올바르지 않습니다. 확인 후 다시 시도해 주세요.',
  authentication_required:
    '카드사에서 결제 인증을 요청했습니다. 다시 시도하신 후 인증 절차를 완료해 주세요.',
  fraud_suspected:
    '보안상의 이유로 결제가 거절되었습니다. 카드사에 문의하시거나 다른 결제 수단을 이용해 주세요.',
  limit_exceeded: '카드 또는 간편결제 한도를 넘었습니다. 다른 결제 수단을 이용해 주세요.',
  wallet_cancelled:
    '간편결제 앱에서 결제가 취소되었습니다. 준비되시면 언제든지 다시 시도해 주세요.',
  other: '결제가 거절되었습니다. 다른 결제 수단을 이용해 주세요.',
};

export const policy: PolicyCopy = {
  free: '{until}까지는 무료로 취소할 수 있습니다.',
  charge: '{until}까지 취소하면 총 금액의 {percent}가 부과됩니다.',
  between: '{from} 경과 후부터 {until}까지 취소하면 총 금액의 {percent}가 부과됩니다.',
  after: '{from} 경과 후에 취소하거나 노쇼(No-show)인 경우 총 금액의 100%가 부과됩니다.',
  always: '취소 시점과 관계없이 취소하거나 노쇼(No-show)인 경우 총 금액의 100%가 부과됩니다.',
  nonRefundable:
    '이 요금은 환불이 불가합니다. 취소 시점과 관계없이 취소하거나 노쇼(No-show)인 경우 총 금액의 100%가 부과됩니다.',
  footer: '모든 시간은 숙소 현지 시간({zone}) 기준입니다. 체크인은 {checkIn}입니다.',
};
