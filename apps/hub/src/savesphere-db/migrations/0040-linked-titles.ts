import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v40 (32-SS6, Milestone 1058, PD-273 as amended by spike 1049): the OWNER-ONLY index of linked titles. A wikilink by ID stores no title, so the passages of `doc_blocks`, which
 * a guest, an AI feature or a replica may read, no longer contain one. The owner's search still finds a note by what it links to through this table.
 *
 * `doc_link_text` holds one row per block of a note body that links by ID: `text` is that block's own passage text and `titles` the current titles of the items it links to, kept apart so a rename changes one
 * column. `doc_link_text_fts` indexes both (external content, the tokenizer of migration 0010), so the words of a query may be split between the text and a title of the same block. The materializer writes the rows;
 * the triggers keep the titles current after a rename and after a link loses its target (a purge). Only the search service reads it: never put it in a guest read model, a passage, a prompt or an export.
 *
 * A later migration that rebuilds `items` or `links` must recreate the triggers named here. Both tables are derived: the FTS table is classified with `SAVESPHERE_FTS_TABLES`, the content table is kept.
 * Never edit once shipped.
 */
const TITLES_OF_ROW = `COALESCE((SELECT group_concat(t.title, ' ') FROM links l JOIN items t ON t.id = l.to_item_id
    WHERE l.from_item_id = doc_link_text.item_id AND l.from_block_id = doc_link_text.block_id AND l.source = 'wikilink'), '')`;

export const saveSphereMigration0040: Migration = {
  version: 40,
  name: 'linked-titles',
  minReaderVersion: 40,
  sql: `
CREATE TABLE doc_link_text (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  block_id TEXT NOT NULL,
  text TEXT NOT NULL,
  titles TEXT NOT NULL,
  PRIMARY KEY (item_id, block_id)
) STRICT;
CREATE VIRTUAL TABLE doc_link_text_fts USING fts5(text, titles, content = 'doc_link_text', content_rowid = 'rowid', tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3');
CREATE TRIGGER doc_link_text_fts_ai AFTER INSERT ON doc_link_text BEGIN
  INSERT INTO doc_link_text_fts(rowid, text, titles) VALUES (new.rowid, new.text, new.titles);
END;
CREATE TRIGGER doc_link_text_fts_ad AFTER DELETE ON doc_link_text BEGIN
  INSERT INTO doc_link_text_fts(doc_link_text_fts, rowid, text, titles) VALUES ('delete', old.rowid, old.text, old.titles);
END;
CREATE TRIGGER doc_link_text_fts_au AFTER UPDATE OF text, titles ON doc_link_text BEGIN
  INSERT INTO doc_link_text_fts(doc_link_text_fts, rowid, text, titles) VALUES ('delete', old.rowid, old.text, old.titles);
  INSERT INTO doc_link_text_fts(rowid, text, titles) VALUES (new.rowid, new.text, new.titles);
END;
CREATE TRIGGER doc_link_text_renamed AFTER UPDATE OF title ON items BEGIN
  UPDATE doc_link_text SET titles = ${TITLES_OF_ROW}
    WHERE (item_id, block_id) IN (SELECT from_item_id, from_block_id FROM links WHERE to_item_id = new.id AND source = 'wikilink');
END;
CREATE TRIGGER doc_link_text_retargeted AFTER UPDATE OF to_item_id ON links WHEN old.source = 'wikilink' BEGIN
  UPDATE doc_link_text SET titles = ${TITLES_OF_ROW} WHERE item_id = old.from_item_id AND block_id = old.from_block_id;
END;
CREATE TRIGGER doc_link_text_unlinked AFTER DELETE ON links WHEN old.source = 'wikilink' BEGIN
  UPDATE doc_link_text SET titles = ${TITLES_OF_ROW} WHERE item_id = old.from_item_id AND block_id = old.from_block_id;
END;
`,
};
