import { monthKey } from '@dude-devtools/savesphere-ai';
import type { DisclosureLedgerPort, DisclosureRecord, LedgerRow } from '@dude-devtools/savesphere-ai';
import { SAVESPHERE_AI_DISCLOSURE_RETENTION_ROWS, SAVESPHERE_AI_LEDGER_LIMIT_MAX, SAVESPHERE_AI_LEDGER_RETENTION_MONTHS } from '@dude-devtools/contracts/hub';
import type { SaveSphereAiLedgerRow, SaveSphereAiUsageGroup } from '@dude-devtools/contracts/hub';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';

/** A disclosure row as stored: counts and closed names, never content. */
export interface AiDisclosureRow {
  id: number;
  at: number;
  task: string;
  providerId: string;
  model: string;
  egress: 'local' | 'cloud';
  bytes: number;
  inputTokens: number;
  outputTokens: number;
  itemCount: number;
  outcome: string;
}

export interface AiLedger extends DisclosureLedgerPort {
  listLedger(options: { month?: string; limit?: number }): SaveSphereAiLedgerRow[];
  listDisclosures(options: { limit?: number }): AiDisclosureRow[];
  usage(month: string): SaveSphereAiUsageGroup[];
  /** The month's disclosure records counted by outcome (the UTC month of each record's time); closed names and counts only. */
  disclosureOutcomes(month: string): Array<{ outcome: string; calls: number }>;
}

/** `YYYY-MM` shifted back by `months` (a calendar-month subtraction on the key, so it needs no clock). */
export function monthBefore(month: string, months: number): string {
  const [year, mon] = [Number(month.slice(0, 4)), Number(month.slice(5, 7))];
  const index = year * 12 + (mon - 1) - months;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/**
 * The SQLite usage ledger and disclosure log (32-SS5, Milestone 1025, migration 0034; PD-252). `record` is the broker's single write per call: one `ai_disclosures` row, and, unless the call was refused before a send,
 * one `ai_ledger` row, in one transaction, then it prunes (the newest 24 months of ledger, the newest 5,000 disclosures). `monthToDateMicroUsd` is a SUM over the month's index. The ONLY strings stored are closed task, provider-id,
 * model-id, egress and outcome names (the tables have no free-text column), so no content, prompt, item id or key can reach them.
 */
export function createAiLedger(db: Db): AiLedger {
  const insertDisclosure = db.prepare('INSERT INTO ai_disclosures(at, task, provider_id, model, egress, bytes, input_tokens, output_tokens, item_count, outcome) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const insertLedger = db.prepare('INSERT INTO ai_ledger(at, month, task, provider_id, model, input_tokens, output_tokens, cost_micro_usd) VALUES(?, ?, ?, ?, ?, ?, ?, ?)');
  const int = (value: number): number => Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0));
  return {
    record(disclosure: DisclosureRecord, ledger: LedgerRow | null): Promise<void> {
      transaction(db, () => {
        insertDisclosure.run(int(disclosure.at), disclosure.task, disclosure.providerId, disclosure.model, disclosure.egress, int(disclosure.bytes), int(disclosure.inputTokens), int(disclosure.outputTokens), int(disclosure.itemCount), disclosure.outcome);
        if (ledger !== null) {
          const month = monthKey(ledger.at);
          insertLedger.run(int(ledger.at), month, ledger.task, ledger.providerId, ledger.model, int(ledger.inputTokens), int(ledger.outputTokens), int(ledger.costMicroUsd));
          db.prepare('DELETE FROM ai_ledger WHERE month < ?').run(monthBefore(month, SAVESPHERE_AI_LEDGER_RETENTION_MONTHS - 1));
        }
        db.prepare('DELETE FROM ai_disclosures WHERE id <= (SELECT id FROM ai_disclosures ORDER BY id DESC LIMIT 1 OFFSET ?)').run(SAVESPHERE_AI_DISCLOSURE_RETENTION_ROWS);
      });
      return Promise.resolve();
    },
    monthToDateMicroUsd(month: string): Promise<number> {
      const row = db.prepare('SELECT COALESCE(SUM(cost_micro_usd), 0) AS total FROM ai_ledger WHERE month = ?').get(month) as { total: number };
      return Promise.resolve(Number(row.total));
    },
    listLedger({ month, limit }) {
      const bound = Math.min(Math.max(1, Math.trunc(limit ?? 100)), SAVESPHERE_AI_LEDGER_LIMIT_MAX);
      const rows = (month === undefined
        ? db.prepare('SELECT id, at, month, task, provider_id, model, input_tokens, output_tokens, cost_micro_usd FROM ai_ledger ORDER BY id DESC LIMIT ?').all(bound)
        : db.prepare('SELECT id, at, month, task, provider_id, model, input_tokens, output_tokens, cost_micro_usd FROM ai_ledger WHERE month = ? ORDER BY id DESC LIMIT ?').all(month, bound)) as Array<Record<string, number | string>>;
      return rows.map((r) => ({
        id: Number(r['id']), at: Number(r['at']), month: String(r['month']), task: String(r['task']) as SaveSphereAiLedgerRow['task'], providerId: String(r['provider_id']), model: String(r['model']),
        inputTokens: Number(r['input_tokens']), outputTokens: Number(r['output_tokens']), costMicroUsd: Number(r['cost_micro_usd']),
      }));
    },
    listDisclosures({ limit }) {
      const bound = Math.min(Math.max(1, Math.trunc(limit ?? 100)), SAVESPHERE_AI_LEDGER_LIMIT_MAX);
      const rows = db.prepare('SELECT id, at, task, provider_id, model, egress, bytes, input_tokens, output_tokens, item_count, outcome FROM ai_disclosures ORDER BY id DESC LIMIT ?').all(bound) as Array<Record<string, number | string>>;
      return rows.map((r) => ({
        id: Number(r['id']), at: Number(r['at']), task: String(r['task']), providerId: String(r['provider_id']), model: String(r['model']), egress: r['egress'] as 'local' | 'cloud', bytes: Number(r['bytes']),
        inputTokens: Number(r['input_tokens']), outputTokens: Number(r['output_tokens']), itemCount: Number(r['item_count']), outcome: String(r['outcome']),
      }));
    },
    disclosureOutcomes(month: string) {
      const rows = db.prepare("SELECT outcome, COUNT(*) AS calls FROM ai_disclosures WHERE strftime('%Y-%m', at / 1000, 'unixepoch') = ? GROUP BY outcome ORDER BY calls DESC, outcome LIMIT 50").all(month) as Array<Record<string, number | string>>;
      return rows.map((r) => ({ outcome: String(r['outcome']), calls: Number(r['calls']) }));
    },
    usage(month: string) {
      const rows = db.prepare('SELECT task, provider_id, COUNT(*) AS calls, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(cost_micro_usd) AS cost FROM ai_ledger WHERE month = ? GROUP BY task, provider_id ORDER BY task, provider_id').all(month) as Array<Record<string, number | string>>;
      return rows.map((r) => ({
        task: String(r['task']) as SaveSphereAiUsageGroup['task'], providerId: String(r['provider_id']), calls: Number(r['calls']), inputTokens: Number(r['input_tokens']), outputTokens: Number(r['output_tokens']), costMicroUsd: Number(r['cost']),
      }));
    },
  };
}
