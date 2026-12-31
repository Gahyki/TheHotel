#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/816c0c0d105b55556fda29a870a6262922eece79bc1b95169b1c3153a2e2a61e/contract';
import endContract from '../../snapshots/816c0c0d105b55556fda29a870a6262922eece79bc1b95169b1c3153a2e2a61e/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/fdb28213c28791b5a6b192e2b25e82339a585e4f074f007b8097388cb872cb50/contract';
import startContract from '../../snapshots/fdb28213c28791b5a6b192e2b25e82339a585e4f074f007b8097388cb872cb50/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  lit,
  sql,
} from '@prisma/orm-postgres/migration';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';

const { sql: db } = postgres({ contract: contractFromJson<End>(endContract) });

// LocalizedText columns: once a value object with fixed keys (zhCN, zhTW), now keyed by BCP 47 tag.
const LOCALIZED_TEXT: ReadonlyArray<readonly [table: string, column: string, at?: string]> = [
  ['Region', 'name'],
  ['Area', 'name'],
  ['Property', 'name'],
  ['Property', 'tagline'],
  ['Property', 'description'],
  ['RoomTier', 'name'],
  ['RoomType', 'name'],
  ['RoomType', 'description'],
  ['CancellationPolicy', 'name'],
  ['RatePlan', 'name'],
  ['PropertyFee', 'name'],
  ['Amenity', 'name'],
  ['Photo', 'alt'],
  ['NearbyPlace', 'name'],
  ['Review', 'bodyTranslations'],
  // Fee names inside stored quotes.
  ['Booking', 'priceBreakdown', '$.lines[*].name'],
];
const OLD_LOCALE_KEYS = [
  ['zhCN', 'zh-CN'],
  ['zhTW', 'zh-TW'],
] as const;

// Amounts inside stored quotes (PriceQuote) and email payloads (BookingMessagePayload), version 1 to 2.
const QUOTE_KEYS = [
  ['roomSubtotalYen', 'roomSubtotal'],
  ['feesYen', 'feeTotal'],
  ['taxableYen', 'taxableAmount'],
  ['taxYen', 'taxAmount'],
  ['totalYen', 'total'],
] as const;
const PAYLOAD_KEYS = [
  ['roomSubtotalYen', 'roomSubtotal'],
  ['feesYen', 'feeTotal'],
  ['taxYen', 'taxAmount'],
  ['totalYen', 'total'],
  ['cancellationFeeYen', 'cancellationFee'],
  ['refundYen', 'refundAmount'],
] as const;
const LINE_KEYS = [
  ['unitYen', 'unitAmount'],
  ['amountYen', 'amount'],
] as const;
// The one-line Japanese address emails used before this migration (columns already renamed):
// 〒<postal code> <prefecture><municipality><street>, then a space and the building when there is one.
const JAPANESE_LINE = `'〒' || "postalCode" || ' ' || "administrativeArea" || "locality" || "addressLine1" || coalesce(' ' || "addressLine2", '')`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      ...this.renameColumn({
        schema: 'public',
        table: 'Property',
        column: 'prefecture',
        to: 'administrativeArea',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Property',
        column: 'municipality',
        to: 'locality',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Property',
        column: 'streetAddress',
        to: 'addressLine1',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Property',
        column: 'building',
        to: 'addressLine2',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Property',
        column: 'romanizedAddress',
        to: 'addressForms',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Property',
        column: 'consumptionTaxBasisPoints',
        to: 'taxBasisPoints',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'RatePlan',
        column: 'nightlyRateYen',
        to: 'nightlyRate',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'RateDay',
        column: 'nightlyRateYen',
        to: 'nightlyRate',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'PropertyFee',
        column: 'amountYen',
        to: 'amount',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Hold',
        column: 'quotedTotalYen',
        to: 'quotedTotal',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Booking',
        column: 'roomSubtotalYen',
        to: 'roomSubtotal',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Booking',
        column: 'feesYen',
        to: 'feeTotal',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Booking',
        column: 'taxYen',
        to: 'taxAmount',
      }),
      ...this.renameColumn({ schema: 'public', table: 'Booking', column: 'totalYen', to: 'total' }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Booking',
        column: 'paidYen',
        to: 'paidAmount',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Booking',
        column: 'refundedYen',
        to: 'refundedAmount',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'Booking',
        column: 'cancellationFeeYen',
        to: 'cancellationFee',
      }),
      ...this.renameColumn({
        schema: 'public',
        table: 'PaymentAttempt',
        column: 'amountYen',
        to: 'amount',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Amenity',
        constraint: 'Amenity_name_shape_56208f23',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Area',
        constraint: 'Area_name_shape_56208f23',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'Booking_locale_check_e3092892',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'Booking_paymentMethod_check_a45dfed3',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'Booking_policyLocale_check_0dbbe2b2',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_money_d2fc9fed',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_total_a64e9ba8',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'CancellationPolicy',
        constraint: 'CancellationPolicy_name_shape_56208f23',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'GuestProfile',
        constraint: 'GuestProfile_preferredLocale_check_4a1a6729',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Hold',
        constraint: 'hold_quote_49aa6a74',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'NearbyPlace',
        constraint: 'NearbyPlace_name_shape_56208f23',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'NearbyPlace',
        constraint: 'nearby_place_in_japan_49405936',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'OutboundMessage',
        constraint: 'OutboundMessage_locale_check_e3092892',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'PaymentAttempt',
        constraint: 'PaymentAttempt_method_check_3b188593',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'PaymentAttempt',
        constraint: 'payment_attempt_amount_8653e37e',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'PaymentAttempt',
        constraint: 'payment_attempt_jpy_f4ba42ed',
      }),
      this.dropDefault({ schema: 'public', table: 'PaymentAttempt', column: 'currency' }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Photo',
        constraint: 'Photo_alt_shape_f32063c9',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'Property_description_shape_23f3561b',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'Property_name_shape_56208f23',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'Property_tagline_shape_9aaceed4',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_in_japan_49405936',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_postal_code_95f97fa1',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_tax_rate_cb6fe272',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_timezone_tokyo_47f94be6',
      }),
      this.dropDefault({ schema: 'public', table: 'Property', column: 'taxBasisPoints' }),
      this.dropDefault({ schema: 'public', table: 'Property', column: 'timezone' }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'PropertyFee',
        constraint: 'PropertyFee_name_shape_56208f23',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'PropertyFee',
        constraint: 'property_fee_amount_e8f583a9',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'RateDay',
        constraint: 'rate_day_rate_7a187ec6',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'RatePlan',
        constraint: 'RatePlan_name_shape_56208f23',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'RatePlan',
        constraint: 'rate_plan_rate_7a187ec6',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Region',
        constraint: 'Region_name_shape_56208f23',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Review',
        constraint: 'Review_bodyTranslations_shape_ab528287',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Review',
        constraint: 'Review_locale_check_e3092892',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'RoomTier',
        constraint: 'RoomTier_name_shape_56208f23',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'RoomType',
        constraint: 'RoomType_description_shape_23f3561b',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'RoomType',
        constraint: 'RoomType_name_shape_56208f23',
      }),
      ...LOCALIZED_TEXT.flatMap(([table, column, at = '$']) =>
        OLD_LOCALE_KEYS.map(([from, to]) =>
          this.renameStoredKey({ schema: 'public', table, column, path: `${at}.${from}`, to }),
        ),
      ),
      ...(
        [
          ['Booking', 'priceBreakdown', QUOTE_KEYS],
          ['OutboundMessage', 'payload', PAYLOAD_KEYS],
        ] as const
      ).flatMap(([table, column, keys]) => [
        ...keys.map(([from, to]) =>
          this.renameStoredKey({ schema: 'public', table, column, path: `$.${from}`, to }),
        ),
        ...LINE_KEYS.map(([from, to]) =>
          this.renameStoredKey({ schema: 'public', table, column, path: `$.lines[*].${from}`, to }),
        ),
        ...(['kind', 'code'] as const).map((key) =>
          this.replaceStoredValue({
            schema: 'public',
            table,
            column,
            path: `$.lines[*].${key}`,
            from: 'consumption_tax',
            to: 'tax',
          }),
        ),
        this.replaceStoredValue({ schema: 'public', table, column, path: '$.version', from: 1, to: 2 }),
      ]),
      // Quotes before this were tax-exclusive.
      this.fillStoredKey({
        schema: 'public',
        table: 'Booking',
        column: 'priceBreakdown',
        path: '$.taxIncluded',
        value: false,
      }),
      // An erased guest's messages were redacted to an empty payload, which the redaction check
      // keeps empty: fill the key with the check off, then empty those payloads again.
      this.dropCheckConstraint({
        schema: 'public',
        table: 'OutboundMessage',
        constraint: 'outbound_message_redacted_f6da5753',
      }),
      this.fillStoredKey({
        schema: 'public',
        table: 'OutboundMessage',
        column: 'payload',
        path: '$.taxIncluded',
        value: false,
      }),
      this.dataTransform(this.endContract, 'keep-redacted-OutboundMessage-payload-empty', {
        check: () =>
          db.public.OutboundMessage.select('id')
            .where((f, fns) => fns.and(fns.ne(f.redactedAt, null), fns.ne(f.payload, {})))
            .limit(1),
        run: () =>
          db.public.OutboundMessage.update({ payload: {} }).where((f, fns) =>
            fns.and(fns.ne(f.redactedAt, null), fns.ne(f.payload, {})),
          ),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'OutboundMessage',
        constraint: 'outbound_message_redacted_f6da5753',
        expression: sql`"redactedAt" IS NULL OR ("toEmail" IS NULL AND "payload" = '{}'::jsonb)`,
      }),
      this.fillStoredKey({
        schema: 'public',
        table: 'Booking',
        column: 'priceBreakdown',
        path: '$.taxName',
        value: { en: 'Tax' },
      }),
      this.addColumn({
        schema: 'public',
        table: 'Booking',
        column: col('currency', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      // Every row written before this migration is a property in Japan priced in yen (the schema
      // pinned Asia/Tokyo, JPY and Japanese addresses), with tax added on top, rounded down.
      this.dataTransform(this.endContract, 'backfill-Booking-currency', {
        backfillsColumn: { schema: 'public', table: 'Booking', column: 'currency' },
        check: () =>
          db.public.Booking.select('id')
            .where((f, fns) => fns.eq(f.currency, null))
            .limit(1),
        run: () => db.public.Booking.update({ currency: 'JPY' }).where((f, fns) => fns.eq(f.currency, null)),
      }),
      this.setNotNull({ schema: 'public', table: 'Booking', column: 'currency' }),
      this.addColumn({
        schema: 'public',
        table: 'Property',
        column: col('countryCode', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.dataTransform(this.endContract, 'backfill-Property-countryCode', {
        backfillsColumn: { schema: 'public', table: 'Property', column: 'countryCode' },
        check: () =>
          db.public.Property.select('id')
            .where((f, fns) => fns.eq(f.countryCode, null))
            .limit(1),
        run: () =>
          db.public.Property.update({ countryCode: 'JP' }).where((f, fns) => fns.eq(f.countryCode, null)),
      }),
      this.setNotNull({ schema: 'public', table: 'Property', column: 'countryCode' }),
      this.addColumn({
        schema: 'public',
        table: 'Property',
        column: col('currency', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.dataTransform(this.endContract, 'backfill-Property-currency', {
        backfillsColumn: { schema: 'public', table: 'Property', column: 'currency' },
        check: () =>
          db.public.Property.select('id')
            .where((f, fns) => fns.eq(f.currency, null))
            .limit(1),
        run: () => db.public.Property.update({ currency: 'JPY' }).where((f, fns) => fns.eq(f.currency, null)),
      }),
      this.setNotNull({ schema: 'public', table: 'Property', column: 'currency' }),
      this.addColumn({
        schema: 'public',
        table: 'Property',
        column: col('taxName', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
      }),
      this.dataTransform(this.endContract, 'backfill-Property-taxName', {
        backfillsColumn: { schema: 'public', table: 'Property', column: 'taxName' },
        check: () =>
          db.public.Property.select('id')
            .where((f, fns) => fns.eq(f.taxName, null))
            .limit(1),
        run: () =>
          db.public.Property.update({ taxName: { en: 'Tax' } }).where((f, fns) => fns.eq(f.taxName, null)),
      }),
      this.setNotNull({ schema: 'public', table: 'Property', column: 'taxName' }),
      this.addColumn({
        schema: 'public',
        table: 'Property',
        column: col('taxRounding', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.dataTransform(this.endContract, 'backfill-Property-taxRounding', {
        backfillsColumn: { schema: 'public', table: 'Property', column: 'taxRounding' },
        check: () =>
          db.public.Property.select('id')
            .where((f, fns) => fns.eq(f.taxRounding, null))
            .limit(1),
        run: () =>
          db.public.Property.update({ taxRounding: 'floor' }).where((f, fns) => fns.eq(f.taxRounding, null)),
      }),
      this.setNotNull({ schema: 'public', table: 'Property', column: 'taxRounding' }),
      // The romanized address was what English and Korean readers got; Japanese and Chinese readers
      // got the Japanese one-line form, kept here under their locales so emails read as before.
      this.alterColumnType({
        schema: 'public',
        table: 'Property',
        column: 'addressForms',
        type: 'jsonb',
        using: `jsonb_build_object('en', "addressForms", 'ko', "addressForms", 'ja', ${JAPANESE_LINE}, 'zh-CN', ${JAPANESE_LINE}, 'zh-TW', ${JAPANESE_LINE})`,
      }),
      this.dropNotNull({ schema: 'public', table: 'Property', column: 'addressForms' }),
      this.alterColumnType({
        schema: 'public',
        table: 'Booking',
        column: 'cancellationFee',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.alterColumnType({
        schema: 'public',
        table: 'Booking',
        column: 'feeTotal',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.alterColumnType({
        schema: 'public',
        table: 'Booking',
        column: 'paidAmount',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.setDefault({
        schema: 'public',
        table: 'Booking',
        column: col('paidAmount', 'int8', {
          default: lit('0'),
          codecRef: { codecId: 'pg/int8number@1' },
        }),
      }),
      this.alterColumnType({
        schema: 'public',
        table: 'Booking',
        column: 'refundedAmount',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.setDefault({
        schema: 'public',
        table: 'Booking',
        column: col('refundedAmount', 'int8', {
          default: lit('0'),
          codecRef: { codecId: 'pg/int8number@1' },
        }),
      }),
      this.alterColumnType({
        schema: 'public',
        table: 'Booking',
        column: 'roomSubtotal',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.alterColumnType({
        schema: 'public',
        table: 'Booking',
        column: 'taxAmount',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.alterColumnType({
        schema: 'public',
        table: 'Booking',
        column: 'total',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.alterColumnType({
        schema: 'public',
        table: 'Hold',
        column: 'quotedTotal',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.alterColumnType({
        schema: 'public',
        table: 'PaymentAttempt',
        column: 'amount',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.dropNotNull({ schema: 'public', table: 'Property', column: 'administrativeArea' }),
      this.dropNotNull({ schema: 'public', table: 'Property', column: 'locality' }),
      this.dropNotNull({ schema: 'public', table: 'Property', column: 'postalCode' }),
      this.alterColumnType({
        schema: 'public',
        table: 'PropertyFee',
        column: 'amount',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.alterColumnType({
        schema: 'public',
        table: 'RateDay',
        column: 'nightlyRate',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.alterColumnType({
        schema: 'public',
        table: 'RatePlan',
        column: 'nightlyRate',
        type: 'int8',
        operationClass: 'widening',
      }),
      this.addColumnWithTemporaryDefault({
        schema: 'public',
        table: 'Booking',
        column: 'taxIncluded',
        type: 'bool',
        temporaryDefault: sql`false`,
      }),
      this.addColumnWithTemporaryDefault({
        schema: 'public',
        table: 'Property',
        column: 'pricesIncludeTax',
        type: 'bool',
        temporaryDefault: sql`false`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Amenity',
        constraint: 'amenity_name_text_e436b8a9',
        expression: sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Area',
        constraint: 'area_name_text_e436b8a9',
        expression: sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_currency_bbe8c718',
        expression: sql`"currency" ~ '^[A-Z]{3}$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_locale_a0c8b5a1',
        expression: sql`"locale" ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_money_e3184b2a',
        expression: sql`"paidAmount" >= 0 AND "refundedAmount" >= 0 AND "refundedAmount" <= "paidAmount"`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_payment_method_8772f8fe',
        expression: sql`"paymentMethod" ~ '^[a-z][a-z0-9_-]{0,31}$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_policy_locale_bef14867',
        expression: sql`"policyLocale" ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_total_114ced4e',
        expression: sql`"roomSubtotal" >= 0 AND "feeTotal" >= 0 AND "taxAmount" >= 0 AND "total" = "roomSubtotal" + "feeTotal" + (CASE WHEN "taxIncluded" THEN 0 ELSE "taxAmount" END) AND (NOT "taxIncluded" OR "taxAmount" <= "total")`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CancellationPolicy',
        constraint: 'cancellation_policy_name_text_e436b8a9',
        expression: sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'GuestProfile',
        constraint: 'guest_profile_locale_2d95549a',
        expression: sql`"preferredLocale" ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Hold',
        constraint: 'hold_quote_0378b182',
        expression: sql`"quotedTotal" >= 0`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'NearbyPlace',
        constraint: 'nearby_place_location_2b5e29df',
        expression: sql`"latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'NearbyPlace',
        constraint: 'nearby_place_name_text_e436b8a9',
        expression: sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'OutboundMessage',
        constraint: 'outbound_message_locale_a0c8b5a1',
        expression: sql`"locale" ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'PaymentAttempt',
        constraint: 'payment_attempt_amount_ac9ba361',
        expression: sql`"amount" >= 0 AND "attemptNo" >= 1`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'PaymentAttempt',
        constraint: 'payment_attempt_currency_bbe8c718',
        expression: sql`"currency" ~ '^[A-Z]{3}$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'PaymentAttempt',
        constraint: 'payment_attempt_method_2dd3e4a2',
        expression: sql`"method" ~ '^[a-z][a-z0-9_-]{0,31}$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Photo',
        constraint: 'photo_alt_text_7e75f2b1',
        expression: sql`jsonb_typeof("alt") = 'object' AND "alt" <> '{}'::jsonb AND NOT jsonb_path_exists("alt", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'Property_taxRounding_check_cd93c435',
        expression: sql`"taxRounding" IN ('floor', 'half_up', 'ceil')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_address_72abb2ee',
        expression: sql`"addressLine1" <> ''`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_address_forms_text_c4189ec5',
        expression: sql`"addressForms" IS NULL OR (jsonb_typeof("addressForms") = 'object' AND "addressForms" <> '{}'::jsonb AND NOT jsonb_path_exists("addressForms", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))'))`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_country_da38685a',
        expression: sql`"countryCode" ~ '^[A-Z]{2}$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_currency_bbe8c718',
        expression: sql`"currency" ~ '^[A-Z]{3}$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_description_text_a140de30',
        expression: sql`jsonb_typeof("description") = 'object' AND "description" <> '{}'::jsonb AND NOT jsonb_path_exists("description", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_location_2b5e29df',
        expression: sql`"latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_name_text_e436b8a9',
        expression: sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_postal_code_f0fec29f',
        expression: sql`"postalCode" IS NULL OR "postalCode" ~ '^[0-9A-Za-z][0-9A-Za-z -]{0,15}$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_tagline_text_a4239995',
        expression: sql`jsonb_typeof("tagline") = 'object' AND "tagline" <> '{}'::jsonb AND NOT jsonb_path_exists("tagline", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_tax_name_text_0e2be811',
        expression: sql`jsonb_typeof("taxName") = 'object' AND "taxName" <> '{}'::jsonb AND NOT jsonb_path_exists("taxName", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_tax_rate_18bcdde9',
        expression: sql`"taxBasisPoints" BETWEEN 0 AND 10000`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Property',
        constraint: 'property_timezone_9628a011',
        expression: sql`"timezone" ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'PropertyFee',
        constraint: 'property_fee_amount_b0224f56',
        expression: sql`"amount" >= 0`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'PropertyFee',
        constraint: 'property_fee_name_text_e436b8a9',
        expression: sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'RateDay',
        constraint: 'rate_day_rate_e21ad32d',
        expression: sql`"nightlyRate" >= 0`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'RatePlan',
        constraint: 'rate_plan_name_text_e436b8a9',
        expression: sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'RatePlan',
        constraint: 'rate_plan_rate_e21ad32d',
        expression: sql`"nightlyRate" >= 0`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Region',
        constraint: 'region_name_text_e436b8a9',
        expression: sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Review',
        constraint: 'review_body_translations_text_f810b29b',
        expression: sql`"bodyTranslations" IS NULL OR (jsonb_typeof("bodyTranslations") = 'object' AND "bodyTranslations" <> '{}'::jsonb AND NOT jsonb_path_exists("bodyTranslations", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))'))`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Review',
        constraint: 'review_locale_a0c8b5a1',
        expression: sql`"locale" ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'RoomTier',
        constraint: 'room_tier_name_text_e436b8a9',
        expression: sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'RoomType',
        constraint: 'room_type_description_text_a140de30',
        expression: sql`jsonb_typeof("description") = 'object' AND "description" <> '{}'::jsonb AND NOT jsonb_path_exists("description", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'RoomType',
        constraint: 'room_type_name_text_e436b8a9',
        expression: sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
