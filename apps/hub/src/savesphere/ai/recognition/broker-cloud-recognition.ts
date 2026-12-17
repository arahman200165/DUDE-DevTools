import { AiError, disclosureFor } from '@dude-devtools/savesphere-ai';
import type { AiErrorCode, AiSlot, Broker } from '@dude-devtools/savesphere-ai';
import { CloudRefusedError } from '../../recognition/cloud-slot.js';
import type { CloudPageRecognition, CloudRecognitionKind, CloudRecognitionProvider } from '../../recognition/cloud-slot.js';
import { MAX_PAGE_TEXT_CHARS } from '../../recognition/processors.js';
import type { HubAi } from '../index.js';

/**
 * The cloud recognition slot's one adapter: the AI broker (32-SS5, Milestone 1031; PD-229, PD-252, PD-253, PD-254). It sends ONE page image through `ai.broker.vision` (kind `vision-ocr`) or `ai.broker.handwriting` (kind
 * `handwriting`) with the task `cloud-recognition` and the item id, so the broker's own rules hold on top of the slot's (the task must be on, the vault and "never send to cloud" are checked again, the monthly SPEND cap
 * must allow the estimate - the default cap is zero, so nothing is sent until the owner sets one - and a disclosure record and a ledger row are written; none holds content). The key lives in the secret store and is read
 * by the adapter only; this file never sees one.
 *
 * - **The result.** The adapter's answer is `{ text }` (the Anthropic adapter validates the JSON and the broker validates the shape; anything else is `invalid-response`, and there is NO repair prompt and no second call).
 *   The text becomes a `PageRecognition` with no regions and `confidence: null`: a model reports no confidence and the framework reads that as "the engine gave no figure", so the page is trusted rather than invented a
 *   number for (`pageState`). Provenance names the provider id and the model the broker resolved.
 * - **Refusals.** The broker's `AiError` codes that correspond to the slot's closed vocabulary become `CloudRefusedError` (`spend-cap`, `vault`, `never-cloud`; `no-provider` and `task-disabled` are `no-provider`;
 *   `unsupported-slot` is `unsupported-kind`). Every other code is rethrown unchanged for the job to map. `refusedBeforeSend` tells the slot which failures happened before a send, so the page counter is not used up by a refusal.
 * - **Available** only when the cloud-recognition task is on, with a CLOUD provider that is registered, has a key and a model with the vision or handwriting slot; otherwise the slot reports `no-provider`.
 */
export const BROKER_CLOUD_PROVIDER_ID = 'broker';
export const CLOUD_RECOGNITION_TASK = 'cloud-recognition';

const SLOT_OF: Readonly<Record<CloudRecognitionKind, AiSlot>> = { 'vision-ocr': 'vision', handwriting: 'handwriting' };

/** The broker failures that happen BEFORE anything is sent (its disclosure outcome is `refused:<code>`, no ledger row). */
const PRE_SEND: ReadonlySet<AiErrorCode> = new Set<AiErrorCode>(['no-provider', 'task-disabled', 'vault', 'never-cloud', 'spend-cap', 'unsupported-slot', 'input-too-large', 'circuit-open']);

/** The slot's refusal for a broker code, or undefined when the code has no counterpart (the job reports it as the broker's own code). */
export function refusalOfAiError(code: AiErrorCode): 'no-provider' | 'vault' | 'never-cloud' | 'spend-cap' | 'unsupported-kind' | undefined {
  switch (code) {
    case 'spend-cap': return 'spend-cap';
    case 'vault': return 'vault';
    case 'never-cloud': return 'never-cloud';
    case 'no-provider': case 'task-disabled': return 'no-provider';
    case 'unsupported-slot': return 'unsupported-kind';
    default: return undefined;
  }
}

export interface BrokerCloudProviderDeps {
  ai: Pick<HubAi, 'broker' | 'settings' | 'providers' | 'keys'>;
}

export interface BrokerCloudProvider extends CloudRecognitionProvider {
  /** The id and model the task would use for a kind now, or undefined when it cannot run. Counts nothing, calls nothing. */
  resolve(kind: CloudRecognitionKind): { providerId: string; model: string } | undefined;
}

export function createBrokerCloudProvider(deps: BrokerCloudProviderDeps): BrokerCloudProvider {
  const { ai } = deps;
  const broker: Broker = ai.broker;

  function resolve(kind: CloudRecognitionKind): { providerId: string; model: string } | undefined {
    const setting = ai.settings.get().tasks[CLOUD_RECOGNITION_TASK];
    if (!setting.enabled || setting.providerId === undefined) return undefined;
    const provider = ai.providers.list().find((p) => p.id === setting.providerId);
    if (provider === undefined || provider.egress !== 'cloud' || !ai.keys.has(provider.id)) return undefined;
    const slot = SLOT_OF[kind];
    if (!provider.slots.includes(slot)) return undefined;
    const model = setting.model === undefined ? provider.models.find((m) => m.slots.includes(slot)) : provider.models.find((m) => m.id === setting.model && m.slots.includes(slot));
    return model === undefined ? undefined : { providerId: provider.id, model: model.id };
  }

  const kindsNow = (): CloudRecognitionKind[] => (['vision-ocr', 'handwriting'] as const).filter((kind) => resolve(kind) !== undefined);

  return {
    id: BROKER_CLOUD_PROVIDER_ID,
    get kinds() { return kindsNow(); },
    get disclosure() { return disclosureFor(CLOUD_RECOGNITION_TASK, 'cloud'); },
    ready: () => kindsNow().length > 0,
    label() {
      const setting = ai.settings.get().tasks[CLOUD_RECOGNITION_TASK];
      return setting.providerId === undefined ? null : ai.settings.get().providers.find((p) => p.id === setting.providerId)?.label ?? null;
    },
    resolve,
    async recognize(request, signal, context): Promise<CloudPageRecognition> {
      const call = { task: CLOUD_RECOGNITION_TASK, itemIds: [context.itemId], signal } as const;
      const input = { image: request.bytes, mediaType: request.mediaType, pages: 1, language: request.language };
      let response;
      try {
        response = request.kind === 'handwriting' ? await broker.handwriting(call, input) : await broker.vision(call, input);
      } catch (error) {
        if (error instanceof AiError) {
          const refusal = refusalOfAiError(error.code);
          if (refusal !== undefined) throw new CloudRefusedError(refusal);
        }
        throw error;
      }
      const text = response.result.text;
      // The model is untrusted: a non-string or an oversized answer is `invalid-response`. No repair prompt, no second call.
      if (typeof text !== 'string' || text.length > MAX_PAGE_TEXT_CHARS) throw new AiError('invalid-response');
      return { page: request.page, text, confidence: null, regions: [], cloud: { provider: response.providerId, model: response.model } };
    },
    refusedBeforeSend: (error) => error instanceof AiError && PRE_SEND.has(error.code),
  };
}
