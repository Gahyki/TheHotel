import type { ErrorCode } from '../../core/errors.ts';
import type { DeclineCode } from '../../payments/port.ts';
import type { PolicyCopy } from '../catalog.ts';

export const errors: Record<ErrorCode, string> = {
  VALIDATION_FAILED: '入力内容に不足または誤りがあります。表示された項目をご確認ください。',
  DATE_INVALID: '存在しない日付です。カレンダーから日付を選択してください。',
  TIME_INVALID: '時刻が正しくありません。24時間表記(HH:MM)で入力してください。',
  STAY_CHECKOUT_NOT_AFTER_CHECKIN: 'チェックアウト日はチェックイン日の翌日以降を選択してください。',
  STAY_IN_PAST:
    'チェックイン日に過去の日付は指定できません。本日(施設の現地時間)以降を選択してください。',
  STAY_TOO_LONG: 'オンラインで予約できる泊数を超えています。泊数を減らしてください。',
  STAY_TOO_FAR_AHEAD: 'その日程はまだ予約を受け付けていません。より近い日付を選択してください。',
  OCCUPANCY_INVALID: 'ご利用人数と部屋数をご確認ください。',
  NAME_INVALID: '有効なお名前を入力してください。',
  NAME_ROMANIZATION_REQUIRED: 'パスポートと同じローマ字表記のお名前もご入力ください。',
  EMAIL_INVALID: '有効なメールアドレスを入力してください。',
  PHONE_INVALID: '国番号(+で始まる番号)を含む有効な電話番号を入力してください。',
  CANCELLATION_RULES_INVALID:
    'キャンセルポリシーの設定が正しくありません。各期間の時間とキャンセル料を確認してください。',
  TIER_LADDER_INVALID: '客室ランクの順序が正しくありません。最上位から欠番なく順に並べてください。',
  PROPERTY_NOT_FOUND: 'この施設が見つかりませんでした。',
  ROOM_TYPE_NOT_FOUND: 'この客室が見つかりませんでした。',
  RATE_PLAN_NOT_FOUND: 'この料金プランは現在提供していません。',
  HOLD_NOT_FOUND: 'お部屋の仮押さえが見つかりませんでした。もう一度ご予約を始めてください。',
  BOOKING_NOT_FOUND: '該当するご予約が見つかりませんでした。',
  PROFILE_NOT_FOUND: '該当するゲスト情報が見つかりませんでした。',
  RATE_NOT_AVAILABLE: 'ご指定の日程に料金が未設定の日があります。別の日程をお試しください。',
  INVENTORY_UNAVAILABLE: '申し訳ございません。ご指定の日程でこのお部屋の空室がなくなりました。',
  INVENTORY_BELOW_ALLOCATED:
    'その日の仮押さえ中・予約済みの部屋数より少ない室数には変更できません。',
  HOLD_EXPIRED: 'お部屋の仮押さえの有効期限が切れました。もう一度空室をご確認ください。',
  HOLD_NOT_ACTIVE: 'このお部屋の仮押さえはすでに使用済みか、解除されています。',
  BOOKING_STATE_INVALID: '現在の状態ではこのご予約を変更できません。',
  CANCELLATION_NOT_ALLOWED: 'このご予約はキャンセルできなくなりました。',
  PAYMENT_IN_PROGRESS: 'お支払いを処理中です。少し時間をおいてから状況をご確認ください。',
  PAYMENT_ATTEMPTS_EXHAUSTED:
    'お支払いが規定の回数を超えて完了しなかったため、お部屋の仮押さえを解除しました。新たにご予約ください。',
  PRICE_CHANGED:
    'お部屋をお選びいただいた後に、ご宿泊の料金が変更されました。お手数ですが、空室状況をもう一度ご確認のうえ、新しい料金でご予約ください。',
  CONFLICT: '同時に別の変更が行われました。ページを更新してもう一度お試しください。',
  PAYMENT_DECLINED:
    'お支払いが承認されませんでした。別のカードまたはお支払い方法をお試しください。',
  PAYMENT_TIMEOUT:
    '決済サービスから時間内に応答がありませんでした。少し時間をおいて状況をご確認ください。二重に請求されることはありません。',
  PAYMENT_ERROR:
    'お支払いを処理できませんでした。もう一度お試しいただくか、別のお支払い方法をご利用ください。',
  HOLD_LIMIT_REACHED:
    'お使いの接続から、すでに複数のお部屋が仮押さえされています。いずれかのご予約を完了または解除するか、数分後に期限が切れるまでお待ちください。',
  UNSUPPORTED_MEDIA_TYPE:
    '読み取れない形式でリクエストが送信されました。ページを再読み込みしてもう一度お試しください。',
  ADMIN_ACCESS_DENIED: 'このページへのアクセス権限がありません。',
  INTERNAL: 'システムで問題が発生しました。少し時間をおいてもう一度お試しください。',
};

export const declines: Record<DeclineCode, string> = {
  insufficient_funds:
    'ご利用可能額が不足しているため、お支払いが承認されませんでした。別のカードまたはお支払い方法をお試しください。',
  card_declined: 'カードが承認されませんでした。別のカードまたはお支払い方法をお試しください。',
  expired_card: 'このカードは有効期限が切れています。別のカードをご利用ください。',
  incorrect_cvc: 'セキュリティコード(CVC)が正しくありません。ご確認のうえもう一度お試しください。',
  authentication_required:
    'カード発行会社による本人確認が必要です。もう一度お試しのうえ、認証手続きを完了してください。',
  fraud_suspected:
    'セキュリティ上の理由により、お支払いが承認されませんでした。カード発行会社にお問い合わせいただくか、別のお支払い方法をご利用ください。',
  limit_exceeded:
    'カードまたはウォレットのご利用限度額を超えています。別のお支払い方法をお試しください。',
  wallet_cancelled:
    'ウォレットアプリでお支払いがキャンセルされました。ご準備ができましたら、もう一度お試しください。',
  other: 'お支払いが承認されませんでした。別のお支払い方法をお試しください。',
};

export const policy: PolicyCopy = {
  free: '{until}までは無料でキャンセルできます。',
  charge: '{until}までのキャンセル料は合計金額の{percent}です。',
  between: '{from}を過ぎてから{until}までのキャンセル料は合計金額の{percent}です。',
  after:
    '{from}を過ぎてからのキャンセル、および無断不泊(ノーショー)の場合は、合計金額の100%を申し受けます。',
  always:
    'キャンセルおよび無断不泊(ノーショー)の場合は、時期にかかわらず合計金額の100%を申し受けます。',
  nonRefundable:
    'この料金プランは返金不可です。キャンセルおよび無断不泊(ノーショー)の場合は、時期にかかわらず合計金額の100%を申し受けます。',
  footer: '時刻はすべて施設の現地時間({zone})です。チェックインは{checkIn}です。',
};
