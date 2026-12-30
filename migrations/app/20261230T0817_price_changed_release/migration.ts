#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/3483aa516811394c40dce5d20c6b65ae3fcb5c232d48476557d7c378ade35963/contract';
import endContract from '../../snapshots/3483aa516811394c40dce5d20c6b65ae3fcb5c232d48476557d7c378ade35963/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/79659bcbb05001951aa26c42a61862636dfd06ce82800a0804aec8ede95f4a88/contract';
import startContract from '../../snapshots/79659bcbb05001951aa26c42a61862636dfd06ce82800a0804aec8ede95f4a88/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Hold',
        constraint: 'Hold_releaseReason_check_fabdaefc',
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Hold',
        constraint: 'Hold_releaseReason_check_56ea62d7',
        expression: sql`"releaseReason" IN ('expired', 'payment_failed', 'guest_abandoned', 'admin', 'price_changed')`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
