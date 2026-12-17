import { createHash } from 'node:crypto';
import { VECTOR_DEFAULT_DIMENSION, VECTOR_DEFAULT_INT8_SCALE } from '../vectors/vector-constants.js';
import type { VectorModelMeta } from '../vectors/vector-store.js';

/**
 * The local embedding engine's constants (32-SS5, Milestone 1028; PD-254 and PD-255 as amended by spike 1002, [RESULTS](../../../../../../docs/delivery/spikes/ss5/vectors/RESULTS.md)).
 *
 * - **The model** is `bge-small-en-v1.5` (MIT, 384 dimensions, a 512-token window), the dynamic-quantized int8 ONNX file of the Xenova repository (34,014,426 bytes). It pools the CLS token (the model's own
 *   `1_Pooling/config.json`: `pooling_mode_cls_token`), then L2-normalizes; the unit vector is quantized to int8 by the vector store with the fixed global scale. Both files are an opt-in, hash-pinned download into the
 *   data directory (`model-assets.ts`), never bundled.
 * - **Windows and the runtime.** `onnxruntime-node` is a native add-on and cannot go inside the SEA: it is the `ort-native/` side folder beside the executable (staged by `hub:stage`, like `pdf-canvas/`), or
 *   `node_modules` in a source or Docker Hub (`ort-session.ts`).
 * - **The child.** Embedding runs in a child of the worker pool: batch size 1, 2 to 4 ONNX intra-op threads, the model passed to ONNX Runtime BY FILE PATH (loading from a buffer added about 120 MB), the 384 MB class
 *   (peak RSS 200 MB for this model; `--max-old-space-size` does not bound ONNX Runtime), one embed child at a time.
 */
export const EMBEDDING_MODEL_ID = 'bge-small-en-v1.5';
export const EMBEDDING_DIMENSION = VECTOR_DEFAULT_DIMENSION;
/** CLS pooling, as the model card's `1_Pooling/config.json` says; `mean` exists for the pure pooling function and its spec only. */
export const EMBEDDING_POOLING = 'cls' as const;

/** The model's window is 512 tokens including `[CLS]` and `[SEP]`: 510 content tokens at most. */
export const EMBED_WINDOW_TOKENS = 512;
export const EMBED_CONTENT_TOKENS_MAX = 510;
/** A long passage is split at 400 to 510 content tokens (preferring a sentence end); the last piece is never shorter than `EMBED_TAIL_TOKENS_MIN`. */
export const EMBED_CHUNK_TOKENS_MIN = 400;
export const EMBED_TAIL_TOKENS_MIN = 64;

/** The worker job kind the pool runs (`workers/worker-job-handlers.ts`); NOT a queue kind: the queue kind is `ai.embed`, which runs in the Hub and hands passages to this worker. */
export const EMBED_WORKER_KIND = 'embed.passages';
/** The embed child's class in MiB (`--max-old-space-size`; the cgroup of a container is sized for it). */
export const EMBED_WORKER_MEMORY_MB = 384;
export const EMBED_THREADS_MIN = 2;
export const EMBED_THREADS_MAX = 4;
/** Per-chunk wall-clock allowance (measured 30 to 145 ms; the slowest 1-thread class is 130 ms), generous because the host may be loaded. */
export const EMBED_CHUNK_TIMEOUT_MS = 5_000;
/** A child's start, model load and exit (cold start 300 to 560 ms in the SEA). */
export const EMBED_CHILD_BASE_TIMEOUT_MS = 30_000;
export const EMBED_CHILD_MAX_TIMEOUT_MS = 4 * 60_000;
/** Passages given to one child; the next batch starts a fresh process, so native memory never accumulates. */
export const EMBED_CHILD_MAX_PASSAGES = 48;
/** The most chunks one child embeds (a safety bound on one request, 48 passages of 2,000 tokens is about 200 chunks). */
export const EMBED_CHILD_MAX_CHUNKS = 512;
/** The cap of PD-254: a passage is embedded up to this many characters. */
export const EMBED_PASSAGE_MAX_CHARS = 8_000;

/** The side folder the Windows build stages beside the executable (and that a source Hub does not need). */
export const ORT_NATIVE_DIR = 'ort-native';

export interface EmbeddingModelFile {
  /** The file name inside the model directory. */
  /** `model_quantized.onnx` and `tokenizer.json` for the embedding model; the transcription models (Milestone 1030) reuse the downloader with their own file names. */
  readonly name: string;
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
}

/**
 * The pinned artifacts (RESULTS.md, "pinned artifacts"): commit-pinned Hugging Face `resolve` URLs and the SHA-256 of the bytes the spike downloaded and ran. A different byte is a refusal, never a warning.
 * OWED-MODEL-LICENCE: the Xenova repository declares no licence field (the original BAAI model is MIT); the model is NOT bundled, only downloaded on the owner's opt-in, and the record is in the plan.
 */
export const EMBEDDING_MODEL_FILES: readonly EmbeddingModelFile[] = [
  {
    name: 'model_quantized.onnx', bytes: 34_014_426, sha256: '6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4',
    url: 'https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/ea104dacec62c0de699686887e3f920caeb4f3e3/onnx/model_quantized.onnx',
  },
  {
    name: 'tokenizer.json', bytes: 711_396, sha256: 'd241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66',
    url: 'https://huggingface.co/BAAI/bge-small-en-v1.5/resolve/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a/tokenizer.json',
  },
];

/** The tokenizer's configuration (the model's `tokenizer_config.json`, 366 bytes), embedded: it is data the tokenizer needs next to `tokenizer.json`, not a second download. */
export const EMBEDDING_TOKENIZER_CONFIG = {
  clean_up_tokenization_spaces: true, cls_token: '[CLS]', do_basic_tokenize: true, do_lower_case: true, mask_token: '[MASK]', model_max_length: 512, never_split: null, pad_token: '[PAD]', sep_token: '[SEP]',
  strip_accents: null, tokenize_chinese_chars: true, tokenizer_class: 'BertTokenizer', unk_token: '[UNK]',
} as const;

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');
const tokenizerFile = EMBEDDING_MODEL_FILES.find((f) => f.name === 'tokenizer.json') as EmbeddingModelFile;
const modelFile = EMBEDDING_MODEL_FILES.find((f) => f.name === 'model_quantized.onnx') as EmbeddingModelFile;

/** The tokenizer part of the processor identity: the pinned `tokenizer.json` hash and the embedded configuration (a constant, so the processor version never needs a file read). */
export const EMBEDDING_TOKENIZER_HASH = sha256Hex(`${tokenizerFile.sha256}\n${JSON.stringify(EMBEDDING_TOKENIZER_CONFIG)}`).slice(0, 32);
export const EMBEDDING_MODEL_FILE_SHA256 = modelFile.sha256;

/** What the vector store records for this model (and what the processor identity is made of: model id, quantization, scale, tokenizer hash). The model FILE's hash is in the id so a different int8 export is a different model. */
export const EMBEDDING_MODEL_META: VectorModelMeta = {
  modelId: `${EMBEDDING_MODEL_ID}-onnx-int8-${modelFile.sha256.slice(0, 8)}`,
  dimension: EMBEDDING_DIMENSION,
  quantization: 'int8',
  scale: VECTOR_DEFAULT_INT8_SCALE,
  tokenizerHash: EMBEDDING_TOKENIZER_HASH,
};

/** The embedding processor's stable name (`derived_artifacts.processor`); its version is derived from the identity (`embedProcessorVersion`). */
export const EMBED_PROCESSOR_NAME = 'embed.bge-small-en-v1.5';
