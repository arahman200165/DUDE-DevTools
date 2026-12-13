import { BUILTIN_ITEM_TYPE_SEEDED_AT, BUILTIN_PROPERTY_DEFS, builtinPropertyDefsOf } from '@dude-devtools/savesphere';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { appendFeed } from '../change-feed.js';
import type { SaveSphereContext } from '../context.js';

/**
 * Seeds the property definitions of the built-in types (32-SS5, Milestone 1009, PD-243, PD-247, PD-249, PD-250) into `property_defs`: `builtin = 1`, a stable id (`builtin:<kind>:<key>`), the fixed
 * `BUILTIN_ITEM_TYPE_SEEDED_AT` stamp and revision 1, so the rows are identical on every Hub. It runs when the structure services are built (every Hub start, after the migrations) and is idempotent: a
 * definition that exists (even one the owner edited or renamed) is never touched, and a name the owner already gave another property of that type is left alone rather than failing the start.
 *
 * The seed writes nothing to the change feed or the audit log (a seeded row is not a change, and a Hub that never uses a built-in kind should not send a replica 19 rows). A replica, though, holds no
 * definitions of its own and reads a stored value through its definition, so the definitions are ANNOUNCED the first time they matter (`announceBuiltinProperties`): one `property-def` feed row at revision 1 per
 * definition, written in the transaction that first creates an item of a built-in kind or first writes a value on one. A replica then reads the body by id from `POST /replica/entities`, like any definition.
 * An owner edit of a definition is a normal feed row (revision 2 and later) whether or not it was announced.
 *
 * Returns how many rows were inserted.
 */
export function seedBuiltinProperties(ctx: SaveSphereContext): number {
  const { db } = ctx;
  const exists = db.prepare('SELECT 1 AS x FROM property_defs WHERE id = ?');
  const typeExists = db.prepare('SELECT 1 AS x FROM item_types WHERE id = ?');
  const insert = db.prepare(
    `INSERT OR IGNORE INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at) VALUES(?, ?, ?, ?, ?, 1, ?, 1, ?, ?)`,
  );
  return transaction(db, () => {
    let inserted = 0;
    for (const def of BUILTIN_PROPERTY_DEFS) {
      if (exists.get(def.id) !== undefined || typeExists.get(def.typeId) === undefined) continue;
      inserted += Number(insert.run(def.id, def.typeId, def.name, def.kind, JSON.stringify(def.config), def.position, BUILTIN_ITEM_TYPE_SEEDED_AT, BUILTIN_ITEM_TYPE_SEEDED_AT).changes);
    }
    return inserted;
  });
}

/**
 * Writes the revision-1 `property-def` feed row of every seeded definition of a built-in type that has no feed row yet (an owner edit already wrote one). Call inside the transaction that first needs a
 * replica to know them. A definition that is not in the table (a name the owner took) is skipped. Returns the rows written; a type with no seeded definitions (note, file, bookmark, canvas) writes none.
 */
export function announceBuiltinProperties(db: Db, typeId: string, at: number): number {
  const defs = builtinPropertyDefsOf(typeId);
  if (defs.length === 0) return 0;
  const present = db.prepare('SELECT revision FROM property_defs WHERE id = ?');
  const announced = db.prepare("SELECT 1 AS x FROM change_feed WHERE entity_kind = 'property-def' AND entity_id = ? LIMIT 1");
  let written = 0;
  for (const def of defs) {
    const row = present.get(def.id) as { revision: number } | undefined;
    if (row === undefined || announced.get(def.id) !== undefined) continue;
    appendFeed(db, { kind: 'property-def', id: def.id, op: 'upsert', revision: row.revision, at, deviceId: null });
    written += 1;
  }
  return written;
}
