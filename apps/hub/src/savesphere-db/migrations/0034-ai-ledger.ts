import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v34 (32-SS5, Milestone 1025, PD-252, PD-263, PD-264): the AI disclosure log and the usage ledger. Two new tables and nothing else; no existing row changes.
 *
 * `ai_disclosures`: one row per call the AI broker resolved to a provider (PD-252: "a disclosure record: task, provider, model, byte and token counts, item IDs count, never content"). The columns are closed names and
 * counts: the task (the closed `AI_TASKS` list), the provider id and model id, the egress class (`local` or `cloud`), bytes sent (0 when the call was refused before a send), input and output tokens, how many items the
 * call covered (a count, never which) and a closed outcome (`ok`, `failed:<code>` or `refused:<code>`). There is deliberately NO free-text column, so a prompt, an answer, an item id or a key cannot reach it by
 * construction. The Hub prunes it to the newest 5,000 rows on write.
 *
 * `ai_ledger`: one row per call that was SENT (a call refused before a send spends nothing and writes none): the UTC `YYYY-MM` month the monthly spend cap is summed over, the task, provider and model, token counts and the
 * cost estimate in integer micro-USD (never a float; 0 for a local or failed call). Its month index is what `monthToDateMicroUsd` sums. The Hub prunes it to the newest 24 months on write.
 *
 * Both are Hub-only derived data (PD-263: "usage ledger" is classified local-only): they are scrubbed from a backup and from a support copy (`SAVESPHERE_SCRUBBED_TABLES`), never in the change feed, a replica or an
 * export. The owner's AI settings are not a table: they live in the existing `settings` table as the row `ai` (the way the reminder, flashcard and recognition settings do), and the provider keys are only in the
 * machine-bound secret store. Never edit once shipped.
 */
export const saveSphereMigration0034: Migration = {
  version: 34,
  name: 'ai-ledger',
  minReaderVersion: 34,
  sql: `
CREATE TABLE ai_disclosures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL CHECK (at >= 0),
  task TEXT NOT NULL CHECK (length(task) BETWEEN 1 AND 40),
  provider_id TEXT NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 64),
  model TEXT NOT NULL CHECK (length(model) <= 128),
  egress TEXT NOT NULL CHECK (egress IN ('local', 'cloud')),
  bytes INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0),
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  item_count INTEGER NOT NULL DEFAULT 0 CHECK (item_count >= 0),
  outcome TEXT NOT NULL CHECK (length(outcome) BETWEEN 2 AND 48 AND (outcome = 'ok' OR outcome GLOB 'failed:*' OR outcome GLOB 'refused:*'))
) STRICT;
CREATE INDEX idx_ai_disclosures_at ON ai_disclosures(at DESC);
CREATE TABLE ai_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL CHECK (at >= 0),
  month TEXT NOT NULL CHECK (length(month) = 7 AND month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  task TEXT NOT NULL CHECK (length(task) BETWEEN 1 AND 40),
  provider_id TEXT NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 64),
  model TEXT NOT NULL CHECK (length(model) <= 128),
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cost_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (cost_micro_usd >= 0)
) STRICT;
CREATE INDEX idx_ai_ledger_month ON ai_ledger(month, task, provider_id);
`,
};
