import type { Migration } from '@dude-devtools/sqlite-store';

/** The class of a set of shares: the strictest of their current policies; a share nothing is known about counts as `excluded`. NULL (not a guest's) is 0. */
const classOf = (shares: string): string =>
  `COALESCE((SELECT MAX(CASE COALESCE(p.ai_policy, 'excluded') WHEN 'excluded' THEN 2 WHEN 'read' THEN 1 ELSE 0 END) FROM json_each(${shares}) s LEFT JOIN guest_share_policies p ON p.share_id = s.value), 0)`;

/**
 * SaveSphere content store schema v47 (32-SS6, Milestone 1076, PD-280 as amended by spike 1050): which content guests wrote.
 *
 * `guest_ranges` is the Yjs struct ID ranges of a document a guest wrote. `guest_prints` is hashes (never text) of 16-character windows of guest text, of shorter guest runs and of guest stroke bytes, which catch
 * verbatim copies. `guest_share_policies` mirrors `shares.ai_policy` and outlives a deleted share, so its policy stays behind. `doc_blocks.guest_shares` is the shares a passage's guest content came through
 * (NULL is the owner's) and `doc_blocks.ai_class` the strictest of their policies (0 owner or full, 1 guest-read, 2 guest-excluded); a policy change recomputes it here.
 * The `guest_id`/`guest_shares` columns do the same for titles, tag and notebook names, property values, attachments and derived artifacts; a rewrite that no longer holds the guest's value clears them, and a
 * derived artifact inherits them from the attachment it was made from. All are kept content. Never edit once shipped.
 */
export const saveSphereMigration0047: Migration = {
  version: 47,
  name: 'guest-provenance',
  minReaderVersion: 47,
  sql: `
CREATE TABLE guest_ranges (
  id INTEGER PRIMARY KEY,
  doc_id TEXT NOT NULL,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  client INTEGER NOT NULL,
  clock_from INTEGER NOT NULL,
  clock_to INTEGER NOT NULL CHECK (clock_to > clock_from),
  guest_id TEXT NOT NULL,
  guest_shares TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('received', 'carried'))
) STRICT;
CREATE INDEX idx_guest_ranges_doc ON guest_ranges(doc_id, client, clock_to);
CREATE INDEX idx_guest_ranges_item ON guest_ranges(item_id);
CREATE TABLE guest_prints (
  kind TEXT NOT NULL CHECK (kind IN ('text16', 'run', 'stroke')),
  hash TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
  guest_id TEXT NOT NULL,
  guest_shares TEXT NOT NULL,
  PRIMARY KEY (kind, hash, doc_id, guest_shares)
) STRICT;
CREATE INDEX idx_guest_prints_item ON guest_prints(item_id);
CREATE TABLE guest_share_policies (
  share_id TEXT PRIMARY KEY,
  ai_policy TEXT NOT NULL CHECK (ai_policy IN ('full', 'read', 'excluded'))
) STRICT;
INSERT INTO guest_share_policies(share_id, ai_policy) SELECT id, ai_policy FROM shares;

ALTER TABLE doc_blocks ADD COLUMN ai_class INTEGER NOT NULL DEFAULT 0 CHECK (ai_class IN (0, 1, 2));
ALTER TABLE doc_blocks ADD COLUMN guest_shares TEXT;
ALTER TABLE items ADD COLUMN title_guest_id TEXT;
ALTER TABLE items ADD COLUMN title_guest_shares TEXT;
ALTER TABLE tags ADD COLUMN guest_id TEXT;
ALTER TABLE tags ADD COLUMN guest_shares TEXT;
ALTER TABLE collections ADD COLUMN guest_id TEXT;
ALTER TABLE collections ADD COLUMN guest_shares TEXT;
ALTER TABLE item_properties ADD COLUMN guest_id TEXT;
ALTER TABLE item_properties ADD COLUMN guest_shares TEXT;
ALTER TABLE attachments ADD COLUMN guest_id TEXT;
ALTER TABLE attachments ADD COLUMN guest_shares TEXT;
ALTER TABLE derived_artifacts ADD COLUMN guest_id TEXT;
ALTER TABLE derived_artifacts ADD COLUMN guest_shares TEXT;

CREATE TRIGGER guest_share_policies_ai AFTER INSERT ON shares BEGIN
  INSERT OR REPLACE INTO guest_share_policies(share_id, ai_policy) VALUES (new.id, new.ai_policy);
END;
CREATE TRIGGER guest_share_policies_au AFTER UPDATE OF ai_policy ON shares BEGIN
  INSERT OR REPLACE INTO guest_share_policies(share_id, ai_policy) VALUES (new.id, new.ai_policy);
  UPDATE doc_blocks SET ai_class = ${classOf('doc_blocks.guest_shares')}
    WHERE guest_shares IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(doc_blocks.guest_shares) WHERE value = new.id);
END;

CREATE TRIGGER items_title_guest_clear AFTER UPDATE OF title ON items
WHEN old.title_guest_id IS NOT NULL AND new.title IS NOT old.title AND (old.title = '' OR instr(lower(new.title), lower(old.title)) = 0) BEGIN
  UPDATE items SET title_guest_id = NULL, title_guest_shares = NULL WHERE id = new.id;
END;
CREATE TRIGGER tags_guest_clear AFTER UPDATE OF name ON tags
WHEN old.guest_id IS NOT NULL AND new.name IS NOT old.name AND instr(lower(new.name), lower(old.name)) = 0 BEGIN
  UPDATE tags SET guest_id = NULL, guest_shares = NULL WHERE id = new.id;
END;
CREATE TRIGGER collections_guest_clear AFTER UPDATE OF name ON collections
WHEN old.guest_id IS NOT NULL AND new.name IS NOT old.name AND instr(lower(new.name), lower(old.name)) = 0 BEGIN
  UPDATE collections SET guest_id = NULL, guest_shares = NULL WHERE id = new.id;
END;
CREATE TRIGGER item_properties_guest_clear AFTER UPDATE OF value_text, value_number, value_bool, value_date, value_json ON item_properties
WHEN old.guest_id IS NOT NULL
  AND (new.value_text IS NOT old.value_text OR new.value_number IS NOT old.value_number OR new.value_bool IS NOT old.value_bool OR new.value_date IS NOT old.value_date OR new.value_json IS NOT old.value_json)
  AND NOT (new.value_text IS NOT NULL AND old.value_text IS NOT NULL AND old.value_text <> '' AND instr(new.value_text, old.value_text) > 0) BEGIN
  UPDATE item_properties SET guest_id = NULL, guest_shares = NULL WHERE item_id = new.item_id AND property_id = new.property_id;
END;
CREATE TRIGGER derived_artifacts_guest_source AFTER INSERT ON derived_artifacts
WHEN EXISTS (SELECT 1 FROM attachments WHERE item_id = new.item_id AND blob_sha256 = new.source_sha256 AND guest_id IS NOT NULL) BEGIN
  UPDATE derived_artifacts SET (guest_id, guest_shares) =
    (SELECT guest_id, guest_shares FROM attachments WHERE item_id = new.item_id AND blob_sha256 = new.source_sha256 AND guest_id IS NOT NULL ORDER BY created_at, id LIMIT 1)
  WHERE id = new.id;
END;
`,
};
