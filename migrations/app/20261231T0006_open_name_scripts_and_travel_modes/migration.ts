#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/115dd38d497116fd0a06407e3dc305ff5d0eece6ca644dc59e221e10401e5159/contract';
import endContract from '../../snapshots/115dd38d497116fd0a06407e3dc305ff5d0eece6ca644dc59e221e10401e5159/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/816c0c0d105b55556fda29a870a6262922eece79bc1b95169b1c3153a2e2a61e/contract';
import startContract from '../../snapshots/816c0c0d105b55556fda29a870a6262922eece79bc1b95169b1c3153a2e2a61e/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, sql } from '@prisma/orm-postgres/migration';

// GuestProfile.nameScript was one of six fixed values; it is now an ISO 15924 code. A legacy mixed
// or other value does not say which script, so it becomes Zyyy (undetermined) until the profile's
// next confirmed booking detects it again.
const NAME_SCRIPTS = [
  ['latin', 'Latn'],
  ['han', 'Hani'],
  ['kana', 'Hrkt'],
  ['hangul', 'Hang'],
  ['mixed', 'Zyyy'],
  ['other', 'Zyyy'],
] as const;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'GuestProfile',
        constraint: 'GuestProfile_nameScript_check_ac9a956b',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'NearbyPlace',
        constraint: 'NearbyPlace_mode_check_8988916e',
      }),
      ...NAME_SCRIPTS.map(([from, to]) =>
        this.replaceStoredValue({
          schema: 'public',
          table: 'GuestProfile',
          column: 'nameScript',
          from,
          to,
        }),
      ),
      this.addCheckConstraint({
        schema: 'public',
        table: 'GuestProfile',
        constraint: 'guest_profile_name_script_b6d1905f',
        expression: sql`"nameScript" IS NULL OR "nameScript" ~ '^[A-Z][a-z]{3}$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'NearbyPlace',
        constraint: 'nearby_place_mode_c811af24',
        expression: sql`"mode" ~ '^[a-z][a-z0-9_]{0,31}$'`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
