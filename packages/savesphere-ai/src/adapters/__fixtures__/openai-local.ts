/** Hand-written fixtures that mimic Ollama and LM Studio OpenAI-compatible replies. Hand-recorded, not captured from a live server. */
export const OLLAMA_CHAT = JSON.stringify({
  id: 'chatcmpl-123', object: 'chat.completion', created: 1_700_000_000, model: 'llama3.2',
  choices: [{ index: 0, message: { role: 'assistant', content: 'Local answer.' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 31, completion_tokens: 4, total_tokens: 35 },
});

/** LM Studio sometimes omits usage. */
export const LMSTUDIO_CHAT_NO_USAGE = JSON.stringify({
  id: 'chatcmpl-lm', object: 'chat.completion', model: 'qwen2.5',
  choices: [{ index: 0, message: { role: 'assistant', content: 'No usage field here.' }, finish_reason: 'stop' }],
});

export const OLLAMA_EMBEDDINGS = JSON.stringify({
  object: 'list', model: 'nomic-embed-text',
  data: [{ object: 'embedding', index: 1, embedding: [0.5, 0.5, 0.5] }, { object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }],
  usage: { prompt_tokens: 9, total_tokens: 9 },
});

export const OLLAMA_EMBEDDINGS_SHORT = JSON.stringify({ object: 'list', data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }] });
export const OLLAMA_EMBEDDINGS_RAGGED = JSON.stringify({ object: 'list', data: [{ index: 0, embedding: [0.1, 0.2] }, { index: 1, embedding: [0.3] }] });

export const OLLAMA_VISION = JSON.stringify({
  id: 'chatcmpl-v', object: 'chat.completion', model: 'llava',
  choices: [{ index: 0, message: { role: 'assistant', content: 'Text on the page' }, finish_reason: 'stop' }], usage: { prompt_tokens: 650, completion_tokens: 5 },
});

export const OLLAMA_REFUSAL = JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: null, refusal: 'LOCAL-REFUSAL-MUST-NEVER-SURFACE' }, finish_reason: 'stop' }] });
export const OLLAMA_CONTENT_FILTER = JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'content_filter' }] });
export const OLLAMA_EMPTY = JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'stop' }] });
export const OLLAMA_NO_CHOICES = JSON.stringify({ choices: [] });
export const OLLAMA_MODEL_MISSING = JSON.stringify({ error: { message: 'model "nope" not found, try pulling it first', type: 'api_error' } });
export const OLLAMA_TRUNCATED = '{"choices":[{"index":0,"message":{"role":"assistant","content":"cut o';
