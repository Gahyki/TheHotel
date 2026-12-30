import type { ErrorCode } from '../../core/errors.ts';
import type { DeclineCode } from '../../payments/port.ts';
import type { PolicyCopy } from '../catalog.ts';

export const errors: Record<ErrorCode, string> = {
  VALIDATION_FAILED: '部分資料缺漏或有誤，請檢查標示的欄位。',
  DATE_INVALID: '此日期不存在，請從日曆中選擇日期。',
  TIME_INVALID: '時間格式不正確，請使用24小時制（HH:MM）。',
  STAY_CHECKOUT_NOT_AFTER_CHECKIN: '退房日期必須比入住日期至少晚一天。',
  STAY_IN_PAST: '入住日期不能早於今天（以住宿地當地時間為準），請重新選擇。',
  STAY_TOO_LONG: '住宿晚數超過線上訂房的上限，請減少晚數。',
  STAY_TOO_FAR_AHEAD: '目前尚未開放這麼遠日期的訂房，請選擇較近的日期。',
  OCCUPANCY_INVALID: '請確認入住人數與房間數。',
  NAME_INVALID: '請輸入有效的姓名。',
  NAME_ROMANIZATION_REQUIRED: '請同時填寫與護照相同的英文拼音姓名。',
  EMAIL_INVALID: '請輸入有效的電子郵件地址。',
  PHONE_INVALID: '請輸入包含國碼（例如 +886）的有效電話號碼。',
  CANCELLATION_RULES_INVALID: '取消政策無效，請檢查每個時段的小時數和收費比例。',
  TIER_LADDER_INVALID: '房型等級順序無效，請從最高等級起依次排列，不要留空缺。',
  PROPERTY_NOT_FOUND: '找不到此住宿。',
  ROOM_TYPE_NOT_FOUND: '找不到此房型。',
  RATE_PLAN_NOT_FOUND: '此價格方案已不再提供。',
  HOLD_NOT_FOUND: '找不到您保留的房間，請重新開始訂房。',
  BOOKING_NOT_FOUND: '找不到此筆訂房。',
  PROFILE_NOT_FOUND: '找不到此房客資料。',
  RATE_NOT_AVAILABLE: '您選擇的日期中有部分晚上尚無房價，請嘗試其他日期。',
  INVENTORY_UNAVAILABLE: '很抱歉，此房間在您選擇的日期已無空房。',
  INVENTORY_BELOW_ALLOCATED: '房間數量不能少於當晚已保留或已預訂的房間數。',
  HOLD_EXPIRED: '您的房間保留已逾時，請重新查詢空房。',
  HOLD_NOT_ACTIVE: '此房間保留已使用或已釋出。',
  BOOKING_STATE_INVALID: '此筆訂房在目前的狀態下無法變更。',
  CANCELLATION_NOT_ALLOWED: '此筆訂房已無法取消。',
  PAYMENT_IN_PROGRESS: '您的付款仍在處理中，請稍候再查看。',
  PAYMENT_ATTEMPTS_EXHAUSTED: '付款未成功的次數過多，房間已釋出，請重新訂房。',
  PRICE_CHANGED: '您選擇房間後住宿價格已變動，請重新查詢空房以查看新價格。',
  CONFLICT: '此內容剛剛被他人同時修改，請重新整理頁面後再試一次。',
  PAYMENT_DECLINED: '付款遭拒，請改用其他信用卡或付款方式。',
  PAYMENT_TIMEOUT: '金流服務未能及時回應，請稍後再查看結果。您不會被重複扣款。',
  PAYMENT_ERROR: '無法完成付款，請再試一次或改用其他付款方式。',
  HOLD_LIMIT_REACHED:
    '您的網路連線已保留多間房間。請先完成或取消其中一筆訂房，或等待幾分鐘讓保留自動逾時。',
  UNSUPPORTED_MEDIA_TYPE: '無法讀取此請求的格式，請重新整理頁面後再試一次。',
  ADMIN_ACCESS_DENIED: '您沒有存取此頁面的權限。',
  INTERNAL: '系統發生問題，請稍後再試。',
};

export const declines: Record<DeclineCode, string> = {
  insufficient_funds: '可用餘額或額度不足，付款遭拒。請改用其他信用卡或付款方式。',
  card_declined: '您的信用卡遭拒，請改用其他信用卡或付款方式。',
  expired_card: '此信用卡已過期，請改用其他信用卡。',
  incorrect_cvc: '安全碼（CVC）不正確，請確認後再試一次。',
  authentication_required: '您的發卡銀行需要驗證此筆付款，請再試一次並完成驗證步驟。',
  fraud_suspected: '基於安全考量，付款遭拒。請聯絡發卡機構或改用其他付款方式。',
  limit_exceeded: '此筆付款超過您的信用卡或電子錢包額度，請改用其他付款方式。',
  wallet_cancelled: '付款已在電子錢包應用程式中取消，您準備好後可隨時再試一次。',
  other: '付款遭拒，請改用其他付款方式。',
};

export const policy: PolicyCopy = {
  free: '截至{until}，可免費取消。',
  charge: '截至{until}取消，將收取總價的{percent}。',
  between: '{from}之後至{until}取消，將收取總價的{percent}。',
  after: '{from}之後取消或未入住，將收取總價的100%。',
  always: '無論何時取消或未入住，均收取總價的100%。',
  nonRefundable: '此價格方案不可退款：無論何時取消或未入住，均收取總價的100%。',
  footer: '以上時間均為住宿地當地時間（{zone}）。入住時間為{checkIn}。',
};
