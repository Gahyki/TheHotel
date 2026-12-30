#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/3483aa516811394c40dce5d20c6b65ae3fcb5c232d48476557d7c378ade35963/contract';
import startContract from '../../snapshots/3483aa516811394c40dce5d20c6b65ae3fcb5c232d48476557d7c378ade35963/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/fdb28213c28791b5a6b192e2b25e82339a585e4f074f007b8097388cb872cb50/contract';
import endContract from '../../snapshots/fdb28213c28791b5a6b192e2b25e82339a585e4f074f007b8097388cb872cb50/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropConstraint({
        schema: 'public',
        table: 'RoomType',
        constraint: 'RoomType_tierId_propertyId_tierKind_fkey',
        kind: 'foreignKey',
      }),
      this.dropConstraint({
        schema: 'public',
        table: 'RoomTier',
        constraint: 'RoomTier_id_propertyId_kind_key',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'RoomTier',
        constraint: 'RoomTier_kind_check_6aea347c',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'RoomTier',
        constraint: 'room_tier_double_king_top_a3d2c7ea',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'RoomType',
        constraint: 'RoomType_tierKind_check_c284f1f5',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'RoomType',
        constraint: 'room_type_double_king_beds_a5bca94a',
      }),
      this.dropIndex({
        schema: 'public',
        table: 'RoomType',
        index: 'RoomType_tierId_propertyId_tierKind_idx_7ada64b4',
      }),
      this.dropColumn({ schema: 'public', table: 'RoomType', column: 'tierKind' }),
      // A former Double King tier keeps its name and rank and takes the best class left.
      this.replaceStoredValue({
        schema: 'public',
        table: 'RoomTier',
        column: 'kind',
        from: 'double_king',
        to: 'suite',
        codecRef: { codecId: 'pg/text@1' },
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'RoomTier',
        constraint: 'RoomTier_kind_check_4df6a512',
        expression: sql`"kind" IN ('suite', 'deluxe', 'superior', 'standard')`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'RoomTier',
        constraint: 'RoomTier_id_propertyId_key',
        columns: ['id', 'propertyId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'RoomType',
        index: 'RoomType_tierId_propertyId_idx_34d5271a',
        columns: ['tierId', 'propertyId'],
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
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
