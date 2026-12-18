import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import { SAVESPHERE_ERROR_REASONS } from './savesphere-notes.schema.js';
import {
  SAVESPHERE_COPILOT_LIMITS, SAVESPHERE_COPILOT_REFUSAL_REASONS, SaveSphereCopilotAskRequest, SaveSphereCopilotDeleteAllRequest, SaveSphereCopilotPreviewRequest,
} from './savesphere-copilot.schema.js';

describe('SaveSphere Copilot contract (Milestone 1035)', () => {
  it('bounds the question, closes the scope and rejects unknown fields', () => {
    const id = '01890000-0000-7000-8000-00000000000a';
    expect(Value.Check(SaveSphereCopilotAskRequest, { question: 'What did I write?' })).toBe(true);
    expect(Value.Check(SaveSphereCopilotAskRequest, { question: 'x', scope: { onlyItemId: id, dateFrom: '2026-01-01T00:00:00.000Z' }, threadId: id, allowGeneralKnowledge: true })).toBe(true);
    expect(Value.Check(SaveSphereCopilotAskRequest, { question: '' })).toBe(false);
    expect(Value.Check(SaveSphereCopilotAskRequest, { question: 'x'.repeat(SAVESPHERE_COPILOT_LIMITS.questionChars + 1) })).toBe(false);
    expect(Value.Check(SaveSphereCopilotAskRequest, { question: 'x', tools: ['delete'] })).toBe(false);
    expect(Value.Check(SaveSphereCopilotAskRequest, { question: 'x', scope: { vault: true } })).toBe(false);
    expect(Value.Check(SaveSphereCopilotPreviewRequest, { question: 'x', allowGeneralKnowledge: true })).toBe(false);
  });

  it('delete-all needs the literal confirmation', () => {
    expect(Value.Check(SaveSphereCopilotDeleteAllRequest, { confirm: true })).toBe(true);
    expect(Value.Check(SaveSphereCopilotDeleteAllRequest, { confirm: false })).toBe(false);
    expect(Value.Check(SaveSphereCopilotDeleteAllRequest, {})).toBe(false);
  });

  it('every refusal reason is in the closed error reasons, once, and the three audit events are in the closed list', () => {
    for (const reason of SAVESPHERE_COPILOT_REFUSAL_REASONS) expect(SAVESPHERE_ERROR_REASONS, reason).toContain(reason);
    expect(new Set(SAVESPHERE_COPILOT_REFUSAL_REASONS).size).toBe(SAVESPHERE_COPILOT_REFUSAL_REASONS.length);
    expect(new Set(SAVESPHERE_ERROR_REASONS).size).toBe(SAVESPHERE_ERROR_REASONS.length);
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.copilot-answer', 'savesphere.copilot-thread-created', 'savesphere.copilot-thread-deleted']));
    expect(SAVESPHERE_COPILOT_LIMITS).toMatchObject({ maxPassages: 20, maxThreads: 200, maxTurns: 50 });
  });
});
