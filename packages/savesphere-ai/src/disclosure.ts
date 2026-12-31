import type { AiTask, EgressClass } from './slots.js';

/**
 * The one place for the plain-language disclosure (PD-252): what a task sends and where. The settings panel shows it before a cloud task is enabled and the
 * ledger shows it beside each record. A local provider sends nothing off the host or LAN, so only counts are kept.
 */
const CLOUD: Readonly<Record<AiTask, string>> = {
  organization: 'Sends the text of the item being organized (up to 12,000 tokens) and your tag and collection names to the cloud provider you chose.',
  summaries: 'Sends the text of the items being summarized to the cloud provider you chose.',
  copilot: 'Sends your question and the passages retrieved for it (each up to 8,000 characters) to the cloud provider you chose.',
  'cloud-recognition': 'Sends page images of the items you scan, including handwritten pages, to the cloud provider you chose. Pen strokes drawn inside a note are not sent.',
  transcription: 'Sends the audio of recordings, in five-minute pieces, to the cloud provider you chose.',
  embeddings: 'Sends the text of every passage you write, in blocks of up to 8,000 characters, to the cloud provider you chose.',
  'resurface-rank': 'Sends nothing to a cloud provider, whatever provider is chosen: it runs on this Hub over the vectors it already stores.',
};

const LOCAL: Readonly<Record<AiTask, string>> = {
  organization: 'Runs on your own endpoint. Nothing leaves your network; only counts (tokens and bytes) are written to the ledger.',
  summaries: 'Runs on your own endpoint. Nothing leaves your network; only counts (tokens and bytes) are written to the ledger.',
  copilot: 'Runs on your own endpoint. Nothing leaves your network; only counts (tokens and bytes) are written to the ledger.',
  'cloud-recognition': 'Runs on your own endpoint. Nothing leaves your network; only counts (tokens and bytes) are written to the ledger.',
  transcription: 'Runs on your own endpoint. Nothing leaves your network; only counts (seconds and bytes) are written to the ledger.',
  embeddings: 'Runs on your own endpoint. Nothing leaves your network; only counts (tokens and bytes) are written to the ledger.',
  'resurface-rank': 'Nothing leaves your network: it runs on this Hub over the vectors it already stores and calls no provider.',
};

const CLOUD_FOOTER = ' Vault items and items marked never send to cloud are never sent. Nothing is sent until you set a monthly spend cap above zero.';

/** The disclosure text for a task and an egress class. */
export function disclosureFor(task: AiTask, egress: EgressClass): string {
  return egress === 'cloud' ? CLOUD[task] + CLOUD_FOOTER : LOCAL[task];
}
