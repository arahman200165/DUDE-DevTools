import { HubApiError } from '@dude-devtools/api-client';
import type { SaveSphereCopilotPreviewResponse, SaveSphereSummaryPreviewResponse } from '@dude-devtools/contracts/hub';
import { MobileHubError } from '../../hub/types';
import { PhoneOwnerError } from '../owner/phone-owner';

/** The fixed sentences of the Android Ask screen (32-SS6, Milestone 1107): never the Hub's own text. */

const AI_SETTINGS = 'Change it in the AI settings of your Hub web interface.';
/** The Hub's closed 409 refusal reasons of a question or a summary. */
const REFUSALS: Readonly<Record<string, string>> = {
  'task-disabled': `This AI task is turned off, so nothing was sent. ${AI_SETTINGS}`,
  paused: `AI is paused on your Hub, so nothing was sent. ${AI_SETTINGS}`,
  'no-provider': `No provider is chosen for this yet. ${AI_SETTINGS}`,
  'spend-cap': `Your monthly spend cap does not allow this. ${AI_SETTINGS}`,
  'unsupported-slot': `The chosen provider or model cannot chat. ${AI_SETTINGS}`,
  'never-cloud': 'An item here is marked "never send to cloud" and the provider is a cloud one, so nothing was sent.',
  vault: 'Vault items are never sent to an AI provider, so nothing was sent.',
  'circuit-open': 'The provider failed several times in a row, so the Hub is not calling it for a while. Try again later.',
  timeout: 'The provider did not answer in time. Nothing was stored; try again.',
  'provider-error': 'The provider reported an error. Nothing was stored; try again.',
  'provider-refused': 'The provider declined to answer.',
  'invalid-response': 'The provider sent an answer that could not be used. Nothing was stored; try again.',
  'input-too-large': 'The passages are larger than the model accepts. Narrow the scope or shorten the question.',
  aborted: 'The request was cancelled.',
  'no-sources': 'Nothing in this scope matches. Widen the scope, or allow an answer from general knowledge.',
  'bad-answer': 'The model did not answer in the required format, so nothing was shown or stored. Try again.',
  'thread-full': 'This thread is full. Start a new thread.',
};
export const FAILED = 'The Hub could not do that. Nothing was changed.';
export const UNREACHABLE = 'Your Hub did not answer. Check that it is reachable, then look again before repeating.';

export const refusalText = (reason: string): string => (Object.hasOwn(REFUSALS, reason) ? REFUSALS[reason]! : FAILED);

export function describeCopilotError(error: unknown): string {
  if (error instanceof PhoneOwnerError || error instanceof MobileHubError) return error.message;
  if (!(error instanceof HubApiError)) return UNREACHABLE;
  if (error.reason !== undefined && Object.hasOwn(REFUSALS, error.reason)) return REFUSALS[error.reason]!;
  if (error.status === 401) return 'This phone is no longer signed in. Sign in again under Settings, Owner sign-in.';
  if (error.status === 404) return 'That no longer exists.';
  if (error.status === 429) return 'Too many requests. Wait a moment and try again.';
  return FAILED;
}

const money = (micro: number): string => `$${(micro / 1_000_000).toFixed(micro < 10_000 ? 6 : 2)}`;
export const count = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

export interface Disclosure {
  readonly headline: string;
  /** What would leave for a cloud provider, by title; empty for a local one. */
  readonly items: readonly string[];
  readonly lines: readonly string[];
  readonly refusal: string | null;
  readonly canSend: boolean;
  /** A cloud provider: nothing is sent until the owner presses Send. */
  readonly needsExplicitSend: boolean;
  readonly provider: string;
}

/** What a preview says before anything is sent (a question or a summary). */
export function disclosureOf(preview: SaveSphereCopilotPreviewResponse | SaveSphereSummaryPreviewResponse): Disclosure {
  const provider = preview.providerId === null ? 'the provider' : preview.model ? `${preview.providerId} (${preview.model})` : preview.providerId;
  const cloud = preview.egress === 'cloud';
  const headline = preview.egress === null ? 'No provider is chosen, so nothing can be sent.'
    : preview.passageCount === 0 ? 'No passage was found, so no notes will be sent.'
      : cloud ? `${count(preview.passageCount, 'passage')} from ${count(preview.itemCount, 'item')} will be sent to ${provider}.`
        : `${count(preview.passageCount, 'passage')} will go to your local provider ${provider}. Nothing leaves your machine.`;
  const lines: string[] = [];
  if (preview.excludedNeverCloud > 0) lines.push(`${count(preview.excludedNeverCloud, 'item')} marked "never send to cloud" left out.`);
  if (preview.droppedPassages > 0) lines.push(`${count(preview.droppedPassages, 'passage')} did not fit and left out.`);
  if (cloud) {
    lines.push(`Estimated cost: ${preview.estimatedCostMicroUsd === null ? 'unknown (this model has no price set)' : money(preview.estimatedCostMicroUsd)}`);
    lines.push(`${preview.cap.allowed ? 'Within' : 'Over'} your monthly cap: ${money(preview.cap.spentMicroUsd)} spent of ${money(preview.cap.monthlyCapMicroUsd)}.`);
  }
  return {
    headline, lines, provider,
    items: cloud ? preview.items.map((item) => item.title || 'Untitled') : [],
    refusal: preview.refusal === null ? null : refusalText(preview.refusal),
    canSend: preview.refusal === null && preview.egress !== null && (!cloud || preview.cap.allowed),
    needsExplicitSend: cloud,
  };
}
