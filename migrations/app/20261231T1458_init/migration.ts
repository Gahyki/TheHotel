#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/5bef98e733e90b74c044ce760adb2823fa4db9e6e935f683abb3899808ebf8a4/contract';
import endContract from '../../snapshots/5bef98e733e90b74c044ce760adb2823fa4db9e6e935f683abb3899808ebf8a4/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  lit,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<never, End> {
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createSchema({ schema: 'public' }),
      this.createTable({
        schema: 'public',
        table: 'Amenity',
        columns: [
          col('code', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('icon', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('name', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('sortOrder', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'amenity_name_text_e436b8a9',
            sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'Area',
        columns: [
          col('code', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('regionCode', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('sortOrder', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
        ],
        constraints: [
          primaryKey(['regionCode', 'code']),
          checkExpression('area_code_ebb22e1a', sql`"code" ~ '^[a-z][a-z0-9-]{0,39}$'`),
          checkExpression(
            'area_name_text_e436b8a9',
            sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'Booking',
        columns: [
          col('adults', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('anonymizedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('cancellationCode', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('cancellationFee', 'int8', { codecRef: { codecId: 'pg/int8number@1' } }),
          col('cancellationReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('cancelledAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('cancelledBy', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('checkIn', 'date', { notNull: true, codecRef: { codecId: 'pg/date-string@1' } }),
          col('checkInAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('checkOut', 'date', { notNull: true, codecRef: { codecId: 'pg/date-string@1' } }),
          col('checkedInAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('checkedOutAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('children', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('confirmedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('currency', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('feeTotal', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('guestEmail', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('guestFamilyName', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('guestFamilyNameLatin', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('guestGivenName', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('guestGivenNameLatin', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('guestPhoneE164', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('guestProfileId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('holdId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('locale', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('marketingEmailConsent', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('nights', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('noShowAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('paidAmount', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8number@1' },
          }),
          col('paymentDeadline', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('paymentDescription', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('paymentMethod', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('policyLocale', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('policySnapshot', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('policyText', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('priceBreakdown', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('propertyId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('ratePlanId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('reference', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('refundedAmount', 'int8', {
            notNull: true,
            default: lit('0'),
            codecRef: { codecId: 'pg/int8number@1' },
          }),
          col('roomSubtotal', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('roomTypeId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('rooms', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('specialRequests', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('taxAmount', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('taxIncluded', 'bool', { notNull: true, codecRef: { codecId: 'pg/bool@1' } }),
          col('total', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'Booking_cancellationCode_check_d214d932',
            sql`"cancellationCode" IN ('attempts_exhausted', 'hold_expired', 'hold_released', 'inventory_lost', 'provider_error', 'staff_cancelled')`,
          ),
          checkExpression(
            'Booking_cancelledBy_check_c8ccc774',
            sql`"cancelledBy" IN ('guest', 'admin', 'system')`,
          ),
          checkExpression(
            'Booking_status_check_46265bd0',
            sql`"status" IN ('pending', 'confirmed', 'cancelled', 'no_show', 'checked_in', 'checked_out')`,
          ),
          checkExpression(
            'booking_anonymized_f2c32bcf',
            sql`"anonymizedAt" IS NULL OR ("guestGivenName" IS NULL AND "guestFamilyName" IS NULL AND "guestGivenNameLatin" IS NULL AND "guestFamilyNameLatin" IS NULL AND "guestEmail" IS NULL AND "guestPhoneE164" IS NULL AND "specialRequests" IS NULL AND "cancellationReason" IS NULL AND NOT "marketingEmailConsent")`,
          ),
          checkExpression(
            'booking_cancelled_5d64be3a',
            sql`("status" = 'cancelled') = ("cancelledAt" IS NOT NULL) AND ("cancelledAt" IS NULL) = ("cancelledBy" IS NULL) AND ("cancelledAt" IS NULL) = ("cancellationCode" IS NULL)`,
          ),
          checkExpression(
            'booking_checked_in_d6bee978',
            sql`"status" <> 'checked_in' OR "checkedInAt" IS NOT NULL`,
          ),
          checkExpression(
            'booking_checked_out_8d2f6095',
            sql`"status" <> 'checked_out' OR ("checkedInAt" IS NOT NULL AND "checkedOutAt" IS NOT NULL)`,
          ),
          checkExpression(
            'booking_confirmed_at_765b3a92',
            sql`"status" = 'pending' OR "confirmedAt" IS NOT NULL OR "status" = 'cancelled'`,
          ),
          checkExpression('booking_currency_bbe8c718', sql`"currency" ~ '^[A-Z]{3}$'`),
          checkExpression(
            'booking_locale_a0c8b5a1',
            sql`"locale" ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`,
          ),
          checkExpression(
            'booking_money_e3184b2a',
            sql`"paidAmount" >= 0 AND "refundedAmount" >= 0 AND "refundedAmount" <= "paidAmount"`,
          ),
          checkExpression(
            'booking_no_show_00beeedc',
            sql`"status" <> 'no_show' OR "noShowAt" IS NOT NULL`,
          ),
          checkExpression(
            'booking_occupancy_f7b027f2',
            sql`"rooms" >= 1 AND "adults" >= 1 AND "children" >= 0`,
          ),
          checkExpression(
            'booking_payment_method_8772f8fe',
            sql`"paymentMethod" ~ '^[a-z][a-z0-9_-]{0,31}$'`,
          ),
          checkExpression(
            'booking_policy_locale_bef14867',
            sql`"policyLocale" ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`,
          ),
          checkExpression(
            'booking_stay_05817290',
            sql`"checkOut" > "checkIn" AND "nights" = ("checkOut" - "checkIn")`,
          ),
          checkExpression(
            'booking_total_114ced4e',
            sql`"roomSubtotal" >= 0 AND "feeTotal" >= 0 AND "taxAmount" >= 0 AND "total" = "roomSubtotal" + "feeTotal" + (CASE WHEN "taxIncluded" THEN 0 ELSE "taxAmount" END) AND (NOT "taxIncluded" OR "taxAmount" <= "total")`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'CancellationPolicy',
        columns: [
          col('code', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('name', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('propertyId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('rules', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'CancellationPolicy_rules_shape_a1bc2c75',
            sql`jsonb_path_match("rules", 'strict $.type() == "array" && !exists($[*] ? (!((@.type() == "object" && exists(@.keyvalue() ? (@.key == "chargeBasisPoints" && (@.value.type() == "number"))) && exists(@.keyvalue() ? (@.key == "hoursBeforeCheckIn" && (@.value.type() == "number"))) && !exists(@.keyvalue() ? (@.key != "chargeBasisPoints" && @.key != "hoursBeforeCheckIn"))))))') IS TRUE`,
          ),
          checkExpression(
            'cancellation_policy_name_text_e436b8a9',
            sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'GuestProfile',
        columns: [
          col('anonymizedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('detailsBookingId', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
          col('email', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('familyName', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('familyNameLatin', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('givenName', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('givenNameLatin', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('marketingEmailConsent', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('marketingEmailConsentAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('nameScript', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('phoneCountry', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('phoneE164', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('preferredLocale', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('termsAcceptedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'guest_profile_anonymized_e862eeae',
            sql`"anonymizedAt" IS NULL OR ("email" IS NULL AND "phoneE164" IS NULL AND "phoneCountry" IS NULL AND "givenName" IS NULL AND "familyName" IS NULL AND "givenNameLatin" IS NULL AND "familyNameLatin" IS NULL AND "marketingEmailConsent" = false)`,
          ),
          checkExpression(
            'guest_profile_email_normalized_63ba0435',
            sql`"email" IS NULL OR "email" = lower("email")`,
          ),
          checkExpression(
            'guest_profile_email_required_f0a795bb',
            sql`"anonymizedAt" IS NOT NULL OR "email" IS NOT NULL`,
          ),
          checkExpression(
            'guest_profile_locale_2d95549a',
            sql`"preferredLocale" ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`,
          ),
          checkExpression(
            'guest_profile_name_script_b6d1905f',
            sql`"nameScript" IS NULL OR "nameScript" ~ '^[A-Z][a-z]{3}$'`,
          ),
          checkExpression(
            'guest_profile_phone_e164_908815bd',
            sql`"phoneE164" IS NULL OR "phoneE164" ~ '^\\+[1-9][0-9]{6,14}$'`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'Hold',
        columns: [
          col('adults', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('checkIn', 'date', { notNull: true, codecRef: { codecId: 'pg/date-string@1' } }),
          col('checkOut', 'date', { notNull: true, codecRef: { codecId: 'pg/date-string@1' } }),
          col('children', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('clientKey', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('expiresAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('policySnapshot', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('propertyId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('quotedCurrency', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('quotedTotal', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('ratePlanId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('releaseReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('releasedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('roomTypeId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('rooms', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('status', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'Hold_releaseReason_check_56ea62d7',
            sql`"releaseReason" IN ('expired', 'payment_failed', 'guest_abandoned', 'admin', 'price_changed')`,
          ),
          checkExpression(
            'Hold_status_check_b51965b0',
            sql`"status" IN ('active', 'converted', 'released')`,
          ),
          checkExpression(
            'hold_client_key_bb69e17e',
            sql`"clientKey" IS NULL OR ("status" = 'active' AND "clientKey" ~ '^[0-9a-f]{64}$')`,
          ),
          checkExpression(
            'hold_occupancy_f7b027f2',
            sql`"rooms" >= 1 AND "adults" >= 1 AND "children" >= 0`,
          ),
          checkExpression('hold_quote_0378b182', sql`"quotedTotal" >= 0`),
          checkExpression(
            'hold_quoted_currency_4f4ac143',
            sql`"quotedCurrency" IS NULL OR "quotedCurrency" ~ '^[A-Z]{3}$'`,
          ),
          checkExpression(
            'hold_release_a82c1f32',
            sql`("status" = 'released') = ("releasedAt" IS NOT NULL AND "releaseReason" IS NOT NULL)`,
          ),
          checkExpression('hold_stay_895ca4da', sql`"checkOut" > "checkIn"`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'InventoryDay',
        columns: [
          col('allocated', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('date', 'date', { notNull: true, codecRef: { codecId: 'pg/date-string@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('roomTypeId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('stopSell', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('total', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'inventory_day_no_oversell_bd8310e8',
            sql`"total" >= 0 AND "allocated" >= 0 AND "allocated" <= "total"`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'NearbyPlace',
        columns: [
          col('code', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('kind', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('latitude', 'float8', { notNull: true, codecRef: { codecId: 'pg/float8@1' } }),
          col('longitude', 'float8', { notNull: true, codecRef: { codecId: 'pg/float8@1' } }),
          col('minutes', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('mode', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('propertyId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('sortOrder', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('nearby_place_kind_e1e111fa', sql`"kind" ~ '^[a-z][a-z0-9_]{0,31}$'`),
          checkExpression(
            'nearby_place_location_2b5e29df',
            sql`"latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180`,
          ),
          checkExpression('nearby_place_minutes_965633e5', sql`"minutes" BETWEEN 1 AND 600`),
          checkExpression('nearby_place_mode_c811af24', sql`"mode" ~ '^[a-z][a-z0-9_]{0,31}$'`),
          checkExpression(
            'nearby_place_name_text_e436b8a9',
            sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'NightAllocation',
        columns: [
          col('bookingId', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
          col('date', 'date', { notNull: true, codecRef: { codecId: 'pg/date-string@1' } }),
          col('expiresAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('holdId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('inventoryDayId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('releasedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('rooms', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'night_allocation_one_owner_178cdfb4',
            sql`("bookingId" IS NULL) = ("expiresAt" IS NOT NULL)`,
          ),
          checkExpression('night_allocation_rooms_b7568f52', sql`"rooms" >= 1`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'OutboundMessage',
        columns: [
          col('attempts', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('availableAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('bookingId', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
          col('claimedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('dedupeKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('kind', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('lastError', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('locale', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('payload', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('redactedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('sentAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('toEmail', 'text', { codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'OutboundMessage_kind_check_8236a803',
            sql`"kind" IN ('booking_confirmation', 'booking_cancellation')`,
          ),
          checkExpression(
            'OutboundMessage_status_check_b1c08d70',
            sql`"status" IN ('pending', 'sending', 'sent', 'failed', 'cancelled')`,
          ),
          checkExpression(
            'outbound_message_locale_a0c8b5a1',
            sql`"locale" ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`,
          ),
          checkExpression(
            'outbound_message_recipient_de0e04e0',
            sql`"status" NOT IN ('pending', 'sending') OR "toEmail" IS NOT NULL`,
          ),
          checkExpression(
            'outbound_message_redacted_f6da5753',
            sql`"redactedAt" IS NULL OR ("toEmail" IS NULL AND "payload" = '{}'::jsonb)`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'PaymentAttempt',
        columns: [
          col('action', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('amount', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('attemptNo', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('bookingId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('completedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('currency', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('declineCode', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('errorCode', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('errorMessage', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('idempotencyKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('method', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('operation', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('paymentToken', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('providerReference', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('providerResponse', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('providerReturn', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('requestedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('retryable', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('status', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'PaymentAttempt_operation_check_e7b5b2db',
            sql`"operation" IN ('authorize', 'capture', 'cancel_authorization', 'refund')`,
          ),
          checkExpression(
            'PaymentAttempt_status_check_81c8dde4',
            sql`"status" IN ('pending', 'requires_action', 'succeeded', 'declined', 'timed_out', 'failed')`,
          ),
          checkExpression(
            'payment_attempt_action_cc0cd498',
            sql`"status" <> 'requires_action' OR "action" IS NOT NULL`,
          ),
          checkExpression(
            'payment_attempt_amount_ac9ba361',
            sql`"amount" >= 0 AND "attemptNo" >= 1`,
          ),
          checkExpression('payment_attempt_currency_bbe8c718', sql`"currency" ~ '^[A-Z]{3}$'`),
          checkExpression(
            'payment_attempt_method_2dd3e4a2',
            sql`"method" ~ '^[a-z][a-z0-9_-]{0,31}$'`,
          ),
          checkExpression(
            'payment_attempt_provider_return_c9851c42',
            sql`"providerReturn" IS NULL OR ("operation" = 'authorize' AND jsonb_typeof("providerReturn") = 'object')`,
          ),
          checkExpression(
            'payment_attempt_retryable_9dd2768b',
            sql`NOT "retryable" OR "status" = 'failed'`,
          ),
          checkExpression(
            'payment_attempt_token_25efc7ac',
            sql`"paymentToken" IS NULL OR "operation" = 'authorize'`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'Photo',
        columns: [
          col('alt', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('credit', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('height', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('propertyId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('roomTypeId', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
          col('sortOrder', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('src', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('width', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'photo_alt_text_7e75f2b1',
            sql`jsonb_typeof("alt") = 'object' AND "alt" <> '{}'::jsonb AND NOT jsonb_path_exists("alt", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
          checkExpression('photo_size_40f8f4dd', sql`"width" > 0 AND "height" > 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'Property',
        columns: [
          col('active', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('addressForms', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('addressLine1', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('addressLine2', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('administrativeArea', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('area', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('checkInTime', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('checkOutTime', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('countryCode', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('currency', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('description', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('latitude', 'float8', { notNull: true, codecRef: { codecId: 'pg/float8@1' } }),
          col('locality', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('longitude', 'float8', { notNull: true, codecRef: { codecId: 'pg/float8@1' } }),
          col('name', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('postalCode', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('pricesIncludeTax', 'bool', { notNull: true, codecRef: { codecId: 'pg/bool@1' } }),
          col('region', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('slug', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('tagline', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('taxBasisPoints', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('taxName', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('taxRounding', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('timezone', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'Property_taxRounding_check_cd93c435',
            sql`"taxRounding" IN ('floor', 'half_up', 'ceil')`,
          ),
          checkExpression('property_address_72abb2ee', sql`"addressLine1" <> ''`),
          checkExpression(
            'property_address_forms_text_c4189ec5',
            sql`"addressForms" IS NULL OR (jsonb_typeof("addressForms") = 'object' AND "addressForms" <> '{}'::jsonb AND NOT jsonb_path_exists("addressForms", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))'))`,
          ),
          checkExpression('property_country_da38685a', sql`"countryCode" ~ '^[A-Z]{2}$'`),
          checkExpression('property_currency_bbe8c718', sql`"currency" ~ '^[A-Z]{3}$'`),
          checkExpression(
            'property_description_text_a140de30',
            sql`jsonb_typeof("description") = 'object' AND "description" <> '{}'::jsonb AND NOT jsonb_path_exists("description", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
          checkExpression(
            'property_location_2b5e29df',
            sql`"latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180`,
          ),
          checkExpression(
            'property_name_text_e436b8a9',
            sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
          checkExpression(
            'property_postal_code_f0fec29f',
            sql`"postalCode" IS NULL OR "postalCode" ~ '^[0-9A-Za-z][0-9A-Za-z -]{0,15}$'`,
          ),
          checkExpression(
            'property_tagline_text_a4239995',
            sql`jsonb_typeof("tagline") = 'object' AND "tagline" <> '{}'::jsonb AND NOT jsonb_path_exists("tagline", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
          checkExpression(
            'property_tax_name_text_0e2be811',
            sql`jsonb_typeof("taxName") = 'object' AND "taxName" <> '{}'::jsonb AND NOT jsonb_path_exists("taxName", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
          checkExpression('property_tax_rate_18bcdde9', sql`"taxBasisPoints" BETWEEN 0 AND 10000`),
          checkExpression(
            'property_times_fb3f4580',
            sql`"checkInTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "checkOutTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`,
          ),
          checkExpression(
            'property_timezone_9628a011',
            sql`"timezone" ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$'`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'PropertyAmenity',
        columns: [
          col('amenityId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('propertyId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
        ],
        constraints: [primaryKey(['propertyId', 'amenityId'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'PropertyFee',
        columns: [
          col('amount', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('code', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('kind', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('propertyId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('taxable', 'bool', { notNull: true, codecRef: { codecId: 'pg/bool@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'PropertyFee_kind_check_62b92882',
            sql`"kind" IN ('per_stay', 'per_night', 'per_guest_night')`,
          ),
          checkExpression('property_fee_amount_b0224f56', sql`"amount" >= 0`),
          checkExpression(
            'property_fee_name_text_e436b8a9',
            sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'RateDay',
        columns: [
          col('date', 'date', { notNull: true, codecRef: { codecId: 'pg/date-string@1' } }),
          col('nightlyRate', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('ratePlanId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
        ],
        constraints: [
          primaryKey(['ratePlanId', 'date']),
          checkExpression('rate_day_rate_e21ad32d', sql`"nightlyRate" >= 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'RatePlan',
        columns: [
          col('active', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('cancellationPolicyId', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
          col('code', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('name', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('nightlyRate', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('refundable', 'bool', { notNull: true, codecRef: { codecId: 'pg/bool@1' } }),
          col('roomTypeId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'rate_plan_name_text_e436b8a9',
            sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
          checkExpression(
            'rate_plan_policy_dff39c07',
            sql`"refundable" = ("cancellationPolicyId" IS NOT NULL)`,
          ),
          checkExpression('rate_plan_rate_e21ad32d', sql`"nightlyRate" >= 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'Region',
        columns: [
          col('code', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('sortOrder', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
        ],
        constraints: [
          primaryKey(['code']),
          checkExpression('region_code_ebb22e1a', sql`"code" ~ '^[a-z][a-z0-9-]{0,39}$'`),
          checkExpression(
            'region_name_text_e436b8a9',
            sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'Review',
        columns: [
          col('authorCountry', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('authorDisplayName', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('body', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('bodyTranslations', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('locale', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('propertyId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('publishedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('rating', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('source', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('stayedOn', 'date', { codecRef: { codecId: 'pg/date-string@1' } }),
          col('title', 'text', { codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('Review_source_check_696bed05', sql`"source" IN ('sample', 'verified')`),
          checkExpression(
            'review_body_translations_text_f810b29b',
            sql`"bodyTranslations" IS NULL OR (jsonb_typeof("bodyTranslations") = 'object' AND "bodyTranslations" <> '{}'::jsonb AND NOT jsonb_path_exists("bodyTranslations", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))'))`,
          ),
          checkExpression(
            'review_locale_a0c8b5a1',
            sql`"locale" ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`,
          ),
          checkExpression('review_rating_6b10de2b', sql`"rating" BETWEEN 1 AND 10`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'RoomTier',
        columns: [
          col('code', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('kind', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('propertyId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('rank', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'RoomTier_kind_check_4df6a512',
            sql`"kind" IN ('suite', 'deluxe', 'superior', 'standard')`,
          ),
          checkExpression(
            'room_tier_name_text_e436b8a9',
            sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
          checkExpression('room_tier_rank_11cbf888', sql`"rank" >= 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'RoomType',
        columns: [
          col('active', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('code', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('description', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('doubleBeds', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('kingBeds', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('maxGuests', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('name', 'jsonb', { notNull: true, codecRef: { codecId: 'pg/jsonb@1' } }),
          col('propertyId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('queenBeds', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('singleBeds', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('sizeSqm', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('sofaBeds', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('tierId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'room_type_beds_966b96d3',
            sql`"kingBeds" >= 0 AND "queenBeds" >= 0 AND "doubleBeds" >= 0 AND "singleBeds" >= 0 AND "sofaBeds" >= 0`,
          ),
          checkExpression('room_type_capacity_d0c810e5', sql`"maxGuests" >= 1 AND "sizeSqm" > 0`),
          checkExpression(
            'room_type_description_text_a140de30',
            sql`jsonb_typeof("description") = 'object' AND "description" <> '{}'::jsonb AND NOT jsonb_path_exists("description", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
          checkExpression(
            'room_type_name_text_e436b8a9',
            sql`jsonb_typeof("name") = 'object' AND "name" <> '{}'::jsonb AND NOT jsonb_path_exists("name", 'strict $.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$"))')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'RoomTypeAmenity',
        columns: [
          col('amenityId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('roomTypeId', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
        ],
        constraints: [primaryKey(['roomTypeId', 'amenityId'])],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Amenity',
        constraint: 'Amenity_code_key',
        columns: ['code'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Booking',
        constraint: 'Booking_holdId_key',
        columns: ['holdId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Booking',
        constraint: 'Booking_reference_key',
        columns: ['reference'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CancellationPolicy',
        constraint: 'CancellationPolicy_propertyId_code_key',
        columns: ['propertyId', 'code'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'GuestProfile',
        constraint: 'GuestProfile_email_key',
        columns: ['email'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'InventoryDay',
        constraint: 'InventoryDay_roomTypeId_date_key',
        columns: ['roomTypeId', 'date'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'NearbyPlace',
        constraint: 'NearbyPlace_propertyId_code_key',
        columns: ['propertyId', 'code'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'NightAllocation',
        constraint: 'NightAllocation_holdId_inventoryDayId_key',
        columns: ['holdId', 'inventoryDayId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'OutboundMessage',
        constraint: 'OutboundMessage_dedupeKey_key',
        columns: ['dedupeKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PaymentAttempt',
        constraint: 'PaymentAttempt_bookingId_operation_attemptNo_key',
        columns: ['bookingId', 'operation', 'attemptNo'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PaymentAttempt',
        constraint: 'PaymentAttempt_idempotencyKey_key',
        columns: ['idempotencyKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Property',
        constraint: 'Property_slug_key',
        columns: ['slug'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PropertyFee',
        constraint: 'PropertyFee_propertyId_code_key',
        columns: ['propertyId', 'code'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'RatePlan',
        constraint: 'RatePlan_roomTypeId_code_key',
        columns: ['roomTypeId', 'code'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'RoomTier',
        constraint: 'RoomTier_id_propertyId_key',
        columns: ['id', 'propertyId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'RoomTier',
        constraint: 'RoomTier_propertyId_code_key',
        columns: ['propertyId', 'code'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'RoomTier',
        constraint: 'RoomTier_propertyId_rank_key',
        columns: ['propertyId', 'rank'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'RoomType',
        constraint: 'RoomType_propertyId_code_key',
        columns: ['propertyId', 'code'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Area',
        index: 'Area_regionCode_idx_65b6bdbe',
        columns: ['regionCode'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Booking',
        index: 'Booking_guestProfileId_idx_87676744',
        columns: ['guestProfileId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Booking',
        index: 'Booking_propertyId_checkIn_idx_fcc1c5a4',
        columns: ['propertyId', 'checkIn'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Booking',
        index: 'Booking_propertyId_idx_4bcae41c',
        columns: ['propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Booking',
        index: 'Booking_ratePlanId_idx_18cf7a69',
        columns: ['ratePlanId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Booking',
        index: 'Booking_roomTypeId_idx_0c4e04bc',
        columns: ['roomTypeId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Booking',
        index: 'Booking_status_checkIn_idx_c581694b',
        columns: ['status', 'checkIn'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CancellationPolicy',
        index: 'CancellationPolicy_propertyId_idx_4bcae41c',
        columns: ['propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Hold',
        index: 'Hold_propertyId_idx_4bcae41c',
        columns: ['propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Hold',
        index: 'Hold_ratePlanId_idx_18cf7a69',
        columns: ['ratePlanId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Hold',
        index: 'Hold_roomTypeId_idx_0c4e04bc',
        columns: ['roomTypeId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Hold',
        index: 'Hold_status_expiresAt_idx_c206f415',
        columns: ['status', 'expiresAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Hold',
        index: 'hold_active_client_c07c88ee',
        columns: ['clientKey', 'expiresAt'],
        extras: { where: sql`"status" = 'active'` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'InventoryDay',
        index: 'InventoryDay_roomTypeId_idx_0c4e04bc',
        columns: ['roomTypeId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'NearbyPlace',
        index: 'NearbyPlace_propertyId_idx_4bcae41c',
        columns: ['propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'NightAllocation',
        index: 'NightAllocation_bookingId_idx_17848f4a',
        columns: ['bookingId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'NightAllocation',
        index: 'NightAllocation_holdId_idx_c9785d82',
        columns: ['holdId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'NightAllocation',
        index: 'NightAllocation_inventoryDayId_idx_0fe219f5',
        columns: ['inventoryDayId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'NightAllocation',
        index: 'night_allocation_active_eb4e20ea',
        columns: ['inventoryDayId'],
        extras: { where: sql`"releasedAt" IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'OutboundMessage',
        index: 'OutboundMessage_bookingId_idx_17848f4a',
        columns: ['bookingId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'OutboundMessage',
        index: 'OutboundMessage_status_availableAt_idx_98697328',
        columns: ['status', 'availableAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PaymentAttempt',
        index: 'PaymentAttempt_bookingId_idx_17848f4a',
        columns: ['bookingId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PaymentAttempt',
        index: 'PaymentAttempt_status_requestedAt_idx_27ce3e29',
        columns: ['status', 'requestedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Photo',
        index: 'Photo_propertyId_idx_4bcae41c',
        columns: ['propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Photo',
        index: 'Photo_propertyId_sortOrder_idx_ec276bcd',
        columns: ['propertyId', 'sortOrder'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Photo',
        index: 'Photo_roomTypeId_idx_0c4e04bc',
        columns: ['roomTypeId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Property',
        index: 'Property_region_area_idx_35d085af',
        columns: ['region', 'area'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PropertyAmenity',
        index: 'PropertyAmenity_amenityId_idx_28149e7b',
        columns: ['amenityId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PropertyAmenity',
        index: 'PropertyAmenity_propertyId_idx_4bcae41c',
        columns: ['propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PropertyFee',
        index: 'PropertyFee_propertyId_idx_4bcae41c',
        columns: ['propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RateDay',
        index: 'RateDay_ratePlanId_idx_18cf7a69',
        columns: ['ratePlanId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RatePlan',
        index: 'RatePlan_cancellationPolicyId_idx_1c1d783e',
        columns: ['cancellationPolicyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RatePlan',
        index: 'RatePlan_roomTypeId_idx_0c4e04bc',
        columns: ['roomTypeId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Review',
        index: 'Review_propertyId_idx_4bcae41c',
        columns: ['propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Review',
        index: 'Review_propertyId_publishedAt_idx_e40bcffb',
        columns: ['propertyId', 'publishedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RoomTier',
        index: 'RoomTier_propertyId_idx_4bcae41c',
        columns: ['propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RoomType',
        index: 'RoomType_propertyId_idx_4bcae41c',
        columns: ['propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RoomType',
        index: 'RoomType_tierId_idx_b5726123',
        columns: ['tierId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RoomType',
        index: 'RoomType_tierId_propertyId_idx_34d5271a',
        columns: ['tierId', 'propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RoomTypeAmenity',
        index: 'RoomTypeAmenity_amenityId_idx_28149e7b',
        columns: ['amenityId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RoomTypeAmenity',
        index: 'RoomTypeAmenity_roomTypeId_idx_0c4e04bc',
        columns: ['roomTypeId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Area',
        foreignKey: {
          name: 'Area_regionCode_fkey',
          columns: ['regionCode'],
          references: { schema: 'public', table: 'Region', columns: ['code'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Booking',
        foreignKey: {
          name: 'Booking_guestProfileId_fkey',
          columns: ['guestProfileId'],
          references: { schema: 'public', table: 'GuestProfile', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Booking',
        foreignKey: {
          name: 'Booking_propertyId_fkey',
          columns: ['propertyId'],
          references: { schema: 'public', table: 'Property', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Booking',
        foreignKey: {
          name: 'Booking_ratePlanId_fkey',
          columns: ['ratePlanId'],
          references: { schema: 'public', table: 'RatePlan', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Booking',
        foreignKey: {
          name: 'Booking_roomTypeId_fkey',
          columns: ['roomTypeId'],
          references: { schema: 'public', table: 'RoomType', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Booking',
        foreignKey: {
          name: 'Booking_holdId_fkey',
          columns: ['holdId'],
          references: { schema: 'public', table: 'Hold', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CancellationPolicy',
        foreignKey: {
          name: 'CancellationPolicy_propertyId_fkey',
          columns: ['propertyId'],
          references: { schema: 'public', table: 'Property', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Hold',
        foreignKey: {
          name: 'Hold_propertyId_fkey',
          columns: ['propertyId'],
          references: { schema: 'public', table: 'Property', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Hold',
        foreignKey: {
          name: 'Hold_ratePlanId_fkey',
          columns: ['ratePlanId'],
          references: { schema: 'public', table: 'RatePlan', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Hold',
        foreignKey: {
          name: 'Hold_roomTypeId_fkey',
          columns: ['roomTypeId'],
          references: { schema: 'public', table: 'RoomType', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'InventoryDay',
        foreignKey: {
          name: 'InventoryDay_roomTypeId_fkey',
          columns: ['roomTypeId'],
          references: { schema: 'public', table: 'RoomType', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'NearbyPlace',
        foreignKey: {
          name: 'NearbyPlace_propertyId_fkey',
          columns: ['propertyId'],
          references: { schema: 'public', table: 'Property', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'NightAllocation',
        foreignKey: {
          name: 'NightAllocation_bookingId_fkey',
          columns: ['bookingId'],
          references: { schema: 'public', table: 'Booking', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'NightAllocation',
        foreignKey: {
          name: 'NightAllocation_holdId_fkey',
          columns: ['holdId'],
          references: { schema: 'public', table: 'Hold', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'NightAllocation',
        foreignKey: {
          name: 'NightAllocation_inventoryDayId_fkey',
          columns: ['inventoryDayId'],
          references: { schema: 'public', table: 'InventoryDay', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'OutboundMessage',
        foreignKey: {
          name: 'OutboundMessage_bookingId_fkey',
          columns: ['bookingId'],
          references: { schema: 'public', table: 'Booking', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PaymentAttempt',
        foreignKey: {
          name: 'PaymentAttempt_bookingId_fkey',
          columns: ['bookingId'],
          references: { schema: 'public', table: 'Booking', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Photo',
        foreignKey: {
          name: 'Photo_propertyId_fkey',
          columns: ['propertyId'],
          references: { schema: 'public', table: 'Property', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Photo',
        foreignKey: {
          name: 'Photo_roomTypeId_fkey',
          columns: ['roomTypeId'],
          references: { schema: 'public', table: 'RoomType', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Property',
        foreignKey: {
          name: 'Property_region_area_fkey',
          columns: ['region', 'area'],
          references: { schema: 'public', table: 'Area', columns: ['regionCode', 'code'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PropertyAmenity',
        foreignKey: {
          name: 'PropertyAmenity_amenityId_fkey',
          columns: ['amenityId'],
          references: { schema: 'public', table: 'Amenity', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PropertyAmenity',
        foreignKey: {
          name: 'PropertyAmenity_propertyId_fkey',
          columns: ['propertyId'],
          references: { schema: 'public', table: 'Property', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PropertyFee',
        foreignKey: {
          name: 'PropertyFee_propertyId_fkey',
          columns: ['propertyId'],
          references: { schema: 'public', table: 'Property', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'RateDay',
        foreignKey: {
          name: 'RateDay_ratePlanId_fkey',
          columns: ['ratePlanId'],
          references: { schema: 'public', table: 'RatePlan', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'RatePlan',
        foreignKey: {
          name: 'RatePlan_cancellationPolicyId_fkey',
          columns: ['cancellationPolicyId'],
          references: { schema: 'public', table: 'CancellationPolicy', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'RatePlan',
        foreignKey: {
          name: 'RatePlan_roomTypeId_fkey',
          columns: ['roomTypeId'],
          references: { schema: 'public', table: 'RoomType', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Review',
        foreignKey: {
          name: 'Review_propertyId_fkey',
          columns: ['propertyId'],
          references: { schema: 'public', table: 'Property', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'RoomTier',
        foreignKey: {
          name: 'RoomTier_propertyId_fkey',
          columns: ['propertyId'],
          references: { schema: 'public', table: 'Property', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'RoomType',
        foreignKey: {
          name: 'RoomType_propertyId_fkey',
          columns: ['propertyId'],
          references: { schema: 'public', table: 'Property', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'RoomType',
        foreignKey: {
          name: 'RoomType_tierId_propertyId_fkey',
          columns: ['tierId', 'propertyId'],
          references: { schema: 'public', table: 'RoomTier', columns: ['id', 'propertyId'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'RoomTypeAmenity',
        foreignKey: {
          name: 'RoomTypeAmenity_amenityId_fkey',
          columns: ['amenityId'],
          references: { schema: 'public', table: 'Amenity', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'RoomTypeAmenity',
        foreignKey: {
          name: 'RoomTypeAmenity_roomTypeId_fkey',
          columns: ['roomTypeId'],
          references: { schema: 'public', table: 'RoomType', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
