import type { ErrorCode } from '../../core/errors.ts';
import type { DeclineCode } from '../../payments/port.ts';
import type { PolicyCopy } from '../catalog.ts';

export const errors: Record<ErrorCode, string> = {
  VALIDATION_FAILED: '部分信息缺失或有误，请检查标出的栏目。',
  DATE_INVALID: '该日期不存在，请从日历中选择日期。',
  TIME_INVALID: '时间格式不正确，请使用24小时制（HH:MM）。',
  STAY_CHECKOUT_NOT_AFTER_CHECKIN: '退房日期必须比入住日期至少晚一天。',
  STAY_IN_PAST: '入住日期不能早于今天（以住宿地当地时间为准），请重新选择。',
  STAY_TOO_LONG: '入住晚数超过了在线预订的上限，请减少晚数。',
  STAY_TOO_FAR_AHEAD: '暂不接受这么远日期的预订，请选择更近的日期。',
  OCCUPANCY_INVALID: '请检查入住人数和房间数。',
  NAME_INVALID: '请输入有效的姓名。',
  NAME_ROMANIZATION_REQUIRED: '请同时填写与护照一致的拼音或英文姓名。',
  EMAIL_INVALID: '请输入有效的电子邮箱地址。',
  PHONE_INVALID: '请输入包含国家或地区代码（例如 +86）的有效电话号码。',
  CANCELLATION_RULES_INVALID: '取消政策无效，请检查每个时段的小时数和收费比例。',
  TIER_LADDER_INVALID: '房型等级顺序无效，请从最高等级起依次排列，不要留空缺。',
  PROPERTY_NOT_FOUND: '未找到该住宿。',
  ROOM_TYPE_NOT_FOUND: '未找到该房型。',
  RATE_PLAN_NOT_FOUND: '该价格方案已不再提供。',
  HOLD_NOT_FOUND: '未找到您保留的房间，请重新开始预订。',
  BOOKING_NOT_FOUND: '未找到该预订。',
  PROFILE_NOT_FOUND: '未找到该住客资料。',
  RATE_NOT_AVAILABLE: '您所选日期中有部分晚上尚无价格，请尝试其他日期。',
  INVENTORY_UNAVAILABLE: '抱歉，该房间在您所选日期已无空房。',
  INVENTORY_BELOW_ALLOCATED: '房间数量不能少于当晚已保留或已预订的房间数。',
  HOLD_EXPIRED: '您的房间保留已过期，请重新查询空房。',
  HOLD_NOT_ACTIVE: '该房间保留已被使用或已释放。',
  BOOKING_STATE_INVALID: '该预订在当前状态下无法更改。',
  CANCELLATION_NOT_ALLOWED: '该预订已无法取消。',
  PAYMENT_IN_PROGRESS: '您的付款仍在处理中，请稍候再查看。',
  PAYMENT_ATTEMPTS_EXHAUSTED: '付款未成功的次数过多，房间已被释放，请重新预订。',
  PRICE_CHANGED: '您选择房间后住宿价格已变更，请重新查询空房以查看新价格。',
  CONFLICT: '此内容刚刚被他人同时修改，请刷新页面后重试。',
  PAYMENT_DECLINED: '付款被拒绝，请尝试其他银行卡或支付方式。',
  PAYMENT_TIMEOUT: '支付服务未能及时响应，请稍后再查看结果。您不会被重复扣款。',
  PAYMENT_ERROR: '付款无法完成，请重试或使用其他支付方式。',
  HOLD_LIMIT_REACHED:
    '您的网络连接已保留了多间房间。请先完成或取消其中一个预订，或等待几分钟让保留自动过期。',
  UNSUPPORTED_MEDIA_TYPE: '请求的格式无法读取，请刷新页面后重试。',
  ADMIN_ACCESS_DENIED: '您没有访问此页面的权限。',
  INTERNAL: '系统出现问题，请稍后再试。',
};

export const declines: Record<DeclineCode, string> = {
  insufficient_funds: '可用余额或额度不足，付款被拒绝。请尝试其他银行卡或支付方式。',
  card_declined: '您的银行卡被拒绝，请尝试其他银行卡或支付方式。',
  expired_card: '该银行卡已过期，请使用其他银行卡。',
  incorrect_cvc: '安全码（CVC）不正确，请核对后重试。',
  authentication_required: '您的发卡银行需要验证此笔付款，请重试并完成验证步骤。',
  fraud_suspected: '出于安全原因，付款被拒绝。请联系发卡机构或使用其他支付方式。',
  limit_exceeded: '此笔付款超出了您的银行卡或钱包限额，请尝试其他支付方式。',
  wallet_cancelled: '付款已在钱包应用中取消，您准备好后可随时重试。',
  other: '付款被拒绝，请尝试其他支付方式。',
};

export const policy: PolicyCopy = {
  free: '截至{until}，可免费取消。',
  charge: '截至{until}取消，将收取总价的{percent}。',
  between: '{from}之后至{until}取消，将收取总价的{percent}。',
  after: '{from}之后取消或未入住，将收取总价的100%。',
  always: '无论何时取消或未入住，均收取总价的100%。',
  nonRefundable: '此价格方案不可退款：无论何时取消或未入住，均收取总价的100%。',
  footer: '以上时间均为住宿地当地时间（{zone}）。入住时间为{checkIn}。',
};
