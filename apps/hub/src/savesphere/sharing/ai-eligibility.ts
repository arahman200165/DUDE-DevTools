import type { Db } from '@dude-devtools/sqlite-store';
import { AI_CLASS_GUEST_EXCLUDED, AI_CLASS_OWNER, aiClassSql } from './provenance.js';

/**
 * THE eligibility predicate of guest writing (32-SS6, Milestone 1076, PD-280): every AI reader asks here and none has its own rule. Two uses:
 *
 *  - `cite`: indexed and quoted back (embeddings, search vectors, Copilot retrieval, a cloud page read the owner asks for). Owner, `full` and `read` content; `excluded` never.
 *  - `derive`: anything that makes or changes something from the content, or runs by itself on it (organize, auto-apply, tasks, summaries, the automatic transcription and recognition passes). Owner and `full` content only.
 *
 * A class is `doc_blocks.ai_class`, or `aiClassSql` of a `guest_shares` column for titles, names, properties, attachments and derived artifacts.
 */
export type AiUse = 'cite' | 'derive';

/** A SQL condition over a class expression (default the passage column `ai_class`). */
export const aiAllows = (use: AiUse, classExpr = 'ai_class'): string => (use === 'derive' ? `${classExpr} = ${AI_CLASS_OWNER}` : `${classExpr} < ${AI_CLASS_GUEST_EXCLUDED}`);

/** The same over a `guest_shares` column. */
export const aiAllowsShares = (use: AiUse, sharesColumn: string): string => aiAllows(use, aiClassSql(sharesColumn));

/** An item's title as it may be put into a prompt: empty when the use does not allow it. */
export function titleForAi(db: Db, itemId: string, use: AiUse): string {
  return (db.prepare(`SELECT title FROM items WHERE id = ? AND ${aiAllowsShares(use, 'title_guest_shares')}`).get(itemId) as { title: string } | undefined)?.title ?? '';
}

/** The ids of the tags or notebooks whose names may be put into a prompt. */
export function namesForAi(db: Db, table: 'tags' | 'collections', use: AiUse): Set<string> {
  return new Set((db.prepare(`SELECT id FROM ${table} WHERE ${aiAllowsShares(use, 'guest_shares')}`).all() as unknown as Array<{ id: string }>).map((r) => r.id));
}

/** Whether a file may be used: a guest's file follows the policy of the shares it came through. */
export function attachmentAllowsAi(db: Db, attachmentId: string, use: AiUse): boolean {
  return db.prepare(`SELECT 1 AS x FROM attachments WHERE id = ? AND ${aiAllowsShares(use, 'guest_shares')}`).get(attachmentId) !== undefined;
}
