#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/9fa5ca7be150609166fc3969666c9790c7c3b051b72da94d1babf802e6524b72/contract';
import startContract from '../../snapshots/9fa5ca7be150609166fc3969666c9790c7c3b051b72da94d1babf802e6524b72/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/b4b1b0595973a07183e2fdcbf161e0d667b3e56c4bcdbe051561dd0c0138823a/contract';
import endContract from '../../snapshots/b4b1b0595973a07183e2fdcbf161e0d667b3e56c4bcdbe051561dd0c0138823a/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_anonymized_445829ef',
      }),
      this.addColumn({
        schema: 'public',
        table: 'Booking',
        column: col('marketingEmailConsent', 'bool', {
          notNull: true,
          default: lit(false),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_anonymized_807c2b23',
        expression: sql`"anonymizedAt" IS NULL OR ("guestGivenName" IS NULL AND "guestFamilyName" IS NULL AND "guestGivenNameLatin" IS NULL AND "guestFamilyNameLatin" IS NULL AND "guestEmail" IS NULL AND "guestPhoneE164" IS NULL AND "specialRequests" IS NULL AND NOT "marketingEmailConsent")`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
