/**
 * Hand-written fixtures that mimic the shapes of real Anthropic Messages API replies (success, the error envelope, a refusal, an empty reply, a truncated body, usage with cache fields).
 * Recorded by hand, not captured from a live account: nothing here proves behaviour against the real service.
 */
export const ANTHROPIC_OK = JSON.stringify({
  id: 'msg_01FixtureOk', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
  content: [{ type: 'text', text: 'The answer is 42.' }],
  stop_reason: 'end_turn', stop_sequence: null,
  usage: { input_tokens: 25, output_tokens: 9, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
});

/** A reply with a thinking block first (omitted display: empty text) and the answer after it; cache tokens count as input. */
export const ANTHROPIC_THINKING = JSON.stringify({
  id: 'msg_01FixtureThinking', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
  content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: 'Done.' }],
  stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 40, cache_creation_input_tokens: 5, cache_read_input_tokens: 100 },
});

export const ANTHROPIC_OCR = JSON.stringify({
  id: 'msg_01FixtureOcr', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
  content: [{ type: 'text', text: '{"text": "Hello\\nworld"}' }], stop_reason: 'end_turn', usage: { input_tokens: 1580, output_tokens: 12 },
});

export const ANTHROPIC_OCR_FENCED = JSON.stringify({
  id: 'msg_01FixtureOcr2', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
  content: [{ type: 'text', text: '```json\n{"text": "scribble"}\n```' }], stop_reason: 'end_turn', usage: { input_tokens: 1700, output_tokens: 8 },
});

export const ANTHROPIC_OCR_NOT_JSON = JSON.stringify({
  id: 'msg_01FixtureOcr3', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
  content: [{ type: 'text', text: 'I could read this: hello' }], stop_reason: 'end_turn', usage: { input_tokens: 1700, output_tokens: 8 },
});

export const ANTHROPIC_REFUSAL = JSON.stringify({
  id: 'msg_01FixtureRefusal', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
  content: [{ type: 'text', text: 'REFUSAL-TEXT-MUST-NEVER-SURFACE I cannot help with that.' }],
  stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: 'EXPLANATION-MUST-NEVER-SURFACE' },
  usage: { input_tokens: 20, output_tokens: 11 },
});

export const ANTHROPIC_EMPTY = JSON.stringify({
  id: 'msg_01FixtureEmpty', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: 'end_turn', usage: { input_tokens: 20, output_tokens: 0 },
});

export const ANTHROPIC_NO_USAGE = JSON.stringify({ id: 'msg_01FixtureNoUsage', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' });

/** A body cut off mid-JSON, as a dropped connection leaves it. */
export const ANTHROPIC_TRUNCATED = '{"id":"msg_01Fixture","type":"message","content":[{"type":"text","text":"The ans';
export const GARBAGE = '<html><body>502 Bad Gateway</body></html>';

export const ANTHROPIC_ERROR_401 = JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' }, request_id: 'req_01' });
export const ANTHROPIC_ERROR_403 = JSON.stringify({ type: 'error', error: { type: 'permission_error', message: 'forbidden' } });
export const ANTHROPIC_ERROR_429 = JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'rate limited' } });
export const ANTHROPIC_ERROR_529 = JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
