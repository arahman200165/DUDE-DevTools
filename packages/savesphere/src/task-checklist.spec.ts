import { describe, expect, it } from 'vitest';
import { isPromotable, parseChecklistLine, planTaskFromChecklist, taskChipFor } from './task-checklist.js';

const opts = { now: '2026-12-16T12:00:00Z', tz: 'UTC' };
const NOTE = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b';

describe('parseChecklistLine', () => {
  it.each([
    ['- [ ] Buy milk', 'Buy milk', false],
    ['- [x] Buy milk', 'Buy milk', true],
    ['* [X]   Buy milk  ', 'Buy milk', true],
    ['  + [ ] nested', 'nested', false],
    ['1. [ ] numbered', 'numbered', false],
    ['12) [x] numbered', 'numbered', true],
    ['- [ ]', '', false],
  ])('reads %j', (line, text, checked) => {
    expect(parseChecklistLine(line)).toEqual({ text, checked });
  });

  it.each(['Buy milk', '- Buy milk', '- [] x', '- [y] x', '-[ ] x', '- [ ]x', '[ ] x', '1.[ ] x', '- [  ] x', ''])('refuses %j', (line) => {
    expect(parseChecklistLine(line)).toBeNull();
  });
});

describe('isPromotable', () => {
  it('accepts unchecked and checked lines with a block ID', () => {
    expect(isPromotable({ text: '- [ ] a', blockId: 'blk_1' })).toBe(true);
    expect(isPromotable({ text: '- [x] a', blockId: 'blk_1' })).toBe(true);
    expect(isPromotable({ text: 'a', checklist: true, blockId: 'blk_1' })).toBe(true);
  });

  it('refuses plain lines, empty items, a missing or bad block ID and already promoted lines', () => {
    expect(isPromotable({ text: 'a', blockId: 'blk_1' })).toBe(false);
    expect(isPromotable({ text: '- [ ] ', blockId: 'blk_1' })).toBe(false);
    expect(isPromotable({ text: '- [ ] a' })).toBe(false);
    expect(isPromotable({ text: '- [ ] a', blockId: null })).toBe(false);
    expect(isPromotable({ text: '- [ ] a', blockId: 'has space' })).toBe(false);
    expect(isPromotable({ text: '- [ ] a', blockId: 'blk_1', taskChipRef: { taskId: 't' } })).toBe(false);
  });
});

describe('planTaskFromChecklist', () => {
  it('plans a task with the quick-add reading', () => {
    const plan = planTaskFromChecklist({ text: '- [ ] Send invoice tomorrow 5pm !high', blockId: 'blk_1' }, NOTE, opts);
    expect(plan).toMatchObject({
      title: 'Send invoice',
      rawTitle: 'Send invoice tomorrow 5pm !high',
      sourceItemId: NOTE,
      sourceBlockId: 'blk_1',
      status: 'todo',
      parsed: { priority: 'high', due: { date: '2026-12-17', time: '17:00' } },
    });
  });

  it('plans a checked line as done and keeps an all-phrase line readable', () => {
    expect(planTaskFromChecklist({ text: '- [x] tomorrow', blockId: 'blk_1' }, NOTE, opts)).toMatchObject({ title: 'tomorrow', status: 'done' });
  });

  it('caps the title and refuses what is not promotable', () => {
    expect(planTaskFromChecklist({ text: `- [ ] ${'a'.repeat(900)}`, blockId: 'blk_1' }, NOTE, opts)!.title).toHaveLength(300);
    expect(planTaskFromChecklist({ text: 'plain', blockId: 'blk_1' }, NOTE, opts)).toBeNull();
    expect(planTaskFromChecklist({ text: '- [ ] a', blockId: 'blk_1', taskChipRef: taskChipFor('t') }, NOTE, opts)).toBeNull();
  });

  it('builds the chip', () => {
    expect(taskChipFor('t1')).toEqual({ taskId: 't1' });
  });
});
