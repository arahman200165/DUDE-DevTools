import type { SaveSpherePropertyDef } from '@dude-devtools/contracts/hub';
import { toFormulaPropertyDef, toFormulaTypeDefs } from '@dude-devtools/savesphere';
import { LIMITS, checkDefinition, fromDisplay, nameIndex, toDisplay, tyStr, type PropertyDef as EngineProperty } from '@dude-devtools/savesphere-formula';

/**
 * The save-time diagnostics of a formula or rollup definition, live while typing (32-SS5, Milestone 1009; PD-245). The owner types and reads PROPERTY NAMES (`prop("Status")`); what is stored and
 * evaluated is `prop("<stable id>")`, so a rename never breaks a formula. `fromDisplay` maps names to IDs (an unknown or ambiguous name is an error at the literal), `checkDefinition` is the engine's save-time
 * gate (parse, type-check, cycles, rollup depth) and `mapBack` puts a position of the stored form back onto the text the owner typed. Pure: no signal, no Hub. Every sentence is the engine's own fixed
 * message (it never contains item content).
 */

export interface FormulaDiagnostic {
  readonly code: string;
  readonly message: string;
  /** Zero-based character offset into the TEXT THE OWNER TYPED, or null when the error has no position. */
  readonly position: number | null;
  /** "1-based column" wording used in the UI. */
  readonly where: string;
}

export type FormulaCheck =
  | { readonly ok: true; readonly stored: string; readonly resultType: string; readonly dependencies: readonly string[]; readonly volatile: boolean }
  | { readonly ok: false; readonly diagnostic: FormulaDiagnostic };

export const FORMULA_MAX_CHARS = LIMITS.maxChars;

const diagnostic = (code: string, message: string, position: number | undefined): FormulaDiagnostic => ({
  code, message, position: position ?? null, where: position === undefined ? 'No position' : `Position ${position + 1}`,
});

type DefLike = Pick<SaveSpherePropertyDef, 'id' | 'typeId' | 'name' | 'kind' | 'config'> & { position?: number; deletedAt?: string | null; conflictOf?: string | null };

export interface FormulaContext {
  readonly typeId: string;
  /** The definition being edited (its stored form is replaced by the candidate); null for a new one. */
  readonly selfId: string | null;
  /** Every live definition loaded so far, of this type and of the types its relations reach. */
  readonly defs: readonly DefLike[];
}

/** The ID a candidate that has no stored ID yet is checked under (never stored). */
export const CANDIDATE_ID = 'candidate-definition';

const typesOf = (context: FormulaContext) => toFormulaTypeDefs(context.defs.filter((def) => def.id !== context.selfId) as unknown as Parameters<typeof toFormulaTypeDefs>[0]);

/** The names the owner may write in `prop("...")`: the other properties of the type, in order. */
export function referencableNames(context: FormulaContext): readonly string[] {
  return context.defs.filter((def) => def.typeId === context.typeId && def.id !== context.selfId && def.deletedAt == null && def.conflictOf == null).map((def) => def.name);
}

function ownIndex(context: FormulaContext) {
  return nameIndex(context.defs.filter((def) => def.typeId === context.typeId && def.id !== context.selfId && def.deletedAt == null && def.conflictOf == null));
}

/** The text to show for a stored formula (`prop("<id>")` becomes `prop("Name")`; an unknown ID is left as it is). */
export function displayOfStored(stored: string, context: FormulaContext): string {
  const result = toDisplay(stored, ownIndex(context));
  return result.ok ? result.source : stored;
}

/** Checks a formula as typed. `ok` carries the stored form (IDs) to send, the result type and the properties it reads. */
export function checkFormulaText(display: string, context: FormulaContext): FormulaCheck {
  if (display.trim() === '') return { ok: false, diagnostic: diagnostic('syntax', 'A formula cannot be empty.', undefined) };
  if (display.length > LIMITS.maxChars) return { ok: false, diagnostic: diagnostic('limit', `A formula is at most ${LIMITS.maxChars} characters.`, LIMITS.maxChars) };
  const stored = fromDisplay(display, ownIndex(context));
  if (!stored.ok) return { ok: false, diagnostic: diagnostic(stored.error.code, stored.error.message, stored.error.pos) };
  const candidate: EngineProperty = { id: context.selfId ?? CANDIDATE_ID, name: 'candidate', kind: 'formula', expr: stored.source };
  const check = checkDefinition(typesOf(context), context.typeId, candidate);
  if (!check.ok) {
    const pos = check.error.pos === undefined ? undefined : stored.mapBack(check.error.pos);
    return { ok: false, diagnostic: diagnostic(check.error.code, check.error.message, pos) };
  }
  return { ok: true, stored: stored.source, resultType: tyStr(check.property.ty), dependencies: check.property.dependencies.map((ref) => ref.id), volatile: check.property.volatile };
}

export interface RollupChoice {
  readonly relationPropertyId: string;
  readonly targetPropertyId: string | null;
  readonly aggregate: string;
  /** The relation belongs to another type and points at this one. */
  readonly reverse?: boolean;
}

export type RollupCheck =
  | { readonly ok: true; readonly resultType: string }
  | { readonly ok: false; readonly diagnostic: FormulaDiagnostic };

/** Checks a rollup (the relation, the target property on the related type and the aggregate) with the same gate a formula uses; the result type tells the owner what the column will hold. */
export function checkRollupChoice(choice: RollupChoice, context: FormulaContext): RollupCheck {
  if (choice.relationPropertyId === '') return { ok: false, diagnostic: diagnostic('unknown-prop', 'Choose the relation property to roll up through.', undefined) };
  if (choice.targetPropertyId === null || choice.targetPropertyId === '') return { ok: false, diagnostic: diagnostic('unknown-prop', 'Choose the property of the related items to aggregate.', undefined) };
  const candidate = toFormulaPropertyDef({
    id: context.selfId ?? CANDIDATE_ID, name: 'candidate', kind: 'rollup',
    config: { relationPropertyId: choice.relationPropertyId, targetPropertyId: choice.targetPropertyId, aggregate: choice.aggregate as 'count', ...(choice.reverse === true ? { reverse: true } : {}) },
  });
  const check = checkDefinition(typesOf(context), context.typeId, candidate);
  if (!check.ok) return { ok: false, diagnostic: diagnostic(check.error.code, check.error.message, check.error.pos) };
  return { ok: true, resultType: tyStr(check.property.ty) };
}

