// Property definitions, the dependency graph, save-time cycle detection and compilation of a whole schema.
import { checkAst } from './checker.js';
import type { CompiledProperty, PropertyKind, PropertyRef, Resolver, RollupFn, StoredKind } from './checker.js';
import { parse } from './parser.js';
import { referencedIds } from './references.js';
import { Abort, BOOLEAN, DATE, LIMITS, NUMBER, TEXT, fail, listOf, tyStr } from './types.js';
import type { FormulaError, Ty } from './types.js';

export type PropertyDef =
  | { id: string; name: string; kind: StoredKind; targetType?: string }
  | { id: string; name: string; kind: 'formula'; expr: string }
  | { id: string; name: string; kind: 'rollup'; relation: string; target: string; fn: RollupFn; reverse?: boolean };

/** One item type: its stable ID and its ordered property definitions. Rollups reach other types through relations. */
export interface TypeDef { id: string; props: PropertyDef[] }

export interface SchemaError extends FormulaError { typeId: string; prop: string }

const SEP = '\u0000';
const keyOf = (typeId: string, id: string): string => `${typeId}${SEP}${id}`;
const validId = (id: unknown): id is string => typeof id === 'string' && id !== '';

const STORED_TY: Record<StoredKind, Ty> = {
  text: TEXT, select: TEXT, url: TEXT, number: NUMBER, checkbox: BOOLEAN, date: DATE, 'multi-select': listOf(TEXT), relation: listOf(TEXT),
};
const STORED_KINDS = new Set<string>(['text', 'number', 'checkbox', 'date', 'select', 'multi-select', 'url', 'relation']);
const ROLLUP_FNS = new Set<string>(['count', 'sum', 'min', 'max', 'average', 'percent_checked', 'earliest', 'latest', 'unique']);

/** The compiled properties of every type, plus the properties that failed to compile (so a reference to one is `broken`, never coerced). */
export class Schema {
  /** typeId -> property ID -> compiled property. Map-based, so any ID is a plain key. */
  readonly types = new Map<string, Map<string, CompiledProperty>>();
  readonly failed = new Map<string, FormulaError>();
  readonly known = new Set<string>();

  get(typeId: string, id: string): CompiledProperty | undefined { return this.types.get(typeId)?.get(id); }

  /** Resolves a property for the checker: the compiled property, or an Abort (`unknown-prop`, or `broken` when it failed). */
  resolve(typeId: string, id: string, pos?: number): CompiledProperty {
    const cp = this.types.get(typeId)?.get(id);
    if (cp !== undefined) return cp;
    const key = keyOf(typeId, id);
    const err = this.failed.get(key);
    if (err !== undefined) return fail('broken', `Property "${id}" is broken: ${err.message}`, pos);
    return fail('unknown-prop', `No property "${id}" on this type`, pos);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Dependency graph

export interface DependencyGraph {
  /** Property key -> the properties it reads directly (only those that exist as a definition). */
  edges: Map<string, PropertyRef[]>;
  /** Every property key in definition order. */
  nodes: Map<string, PropertyRef>;
  /** Formulas that could not even be parsed: no edges are known for them. */
  unreadable: Map<string, FormulaError>;
}

export function refKey(r: PropertyRef): string { return keyOf(r.typeId, r.id); }

/** The direct dependencies of a definition. A formula reads the IDs in its `prop()` calls; a rollup reads its relation and its target. */
function directDeps(def: PropertyDef, typeId: string, defs: Map<string, Map<string, PropertyDef>>): PropertyRef[] {
  if (def.kind === 'formula') return referencedIds(parse(def.expr)).map((id) => ({ typeId, id }));
  if (def.kind === 'rollup') {
    if (def.reverse === true) {
      const owner = relationOwner(defs, typeId, def.relation);
      return [{ typeId: owner, id: def.relation }, { typeId: owner, id: def.target }];
    }
    const out: PropertyRef[] = [{ typeId, id: def.relation }];
    const rel = defs.get(typeId)?.get(def.relation);
    if (rel !== undefined && rel.kind === 'relation' && typeof rel.targetType === 'string') out.push({ typeId: rel.targetType, id: def.target });
    return out;
  }
  return [];
}

/** The type that defines the relation a reverse rollup reads (property IDs are unique across types); `typeId` itself when none does, so the reference resolves as unknown. */
function relationOwner(defs: Map<string, Map<string, PropertyDef>>, typeId: string, relationId: string): string {
  let other = typeId;
  for (const [owner, props] of defs) {
    const def = props.get(relationId);
    if (def?.kind !== 'relation') continue;
    if (def.targetType === typeId) return owner;
    other = owner;
  }
  return other;
}

function indexDefs(types: TypeDef[]): Map<string, Map<string, PropertyDef>> {
  const out = new Map<string, Map<string, PropertyDef>>();
  for (const t of types) {
    if (out.has(t.id)) continue;
    const m = new Map<string, PropertyDef>();
    for (const p of t.props) if (validId(p.id) && !m.has(p.id)) m.set(p.id, p);
    out.set(t.id, m);
  }
  return out;
}

/** Builds the graph of which property reads which. A formula that does not parse contributes a node and no edges. */
export function buildDependencyGraph(all: TypeDef[]): DependencyGraph {
  const types = all.filter((t, i) => all.findIndex((u) => u.id === t.id) === i);
  const defs = indexDefs(types);
  const g: DependencyGraph = { edges: new Map(), nodes: new Map(), unreadable: new Map() };
  for (const t of types) {
    const m = defs.get(t.id);
    for (const p of t.props) {
      if (!validId(p.id)) continue;
      const k = keyOf(t.id, p.id);
      if (g.nodes.has(k)) continue;
      g.nodes.set(k, { typeId: t.id, id: p.id });
      try {
        g.edges.set(k, directDeps(m!.get(p.id)!, t.id, defs).filter((r) => defs.get(r.typeId)?.has(r.id)));
      } catch (e) {
        if (!(e instanceof Abort)) throw e;
        g.unreadable.set(k, e.error);
        g.edges.set(k, []);
      }
    }
  }
  return g;
}

/**
 * Strongly connected components in dependency order (a property's dependencies come before it), by an iterative Tarjan walk so that a
 * long chain of properties never exhausts the stack.
 */
function components(g: DependencyGraph): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  let counter = 0;
  for (const root of g.nodes.keys()) {
    if (index.has(root)) continue;
    const work: Array<{ k: string; i: number }> = [{ k: root, i: 0 }];
    index.set(root, counter); low.set(root, counter); counter++;
    stack.push(root); onStack.add(root);
    while (work.length > 0) {
      const frame = work[work.length - 1];
      const deps = g.edges.get(frame.k)!;
      if (frame.i < deps.length) {
        const w = refKey(deps[frame.i++]);
        if (!index.has(w)) {
          index.set(w, counter); low.set(w, counter); counter++;
          stack.push(w); onStack.add(w);
          work.push({ k: w, i: 0 });
        } else if (onStack.has(w)) low.set(frame.k, Math.min(low.get(frame.k)!, index.get(w)!));
      } else {
        if (low.get(frame.k) === index.get(frame.k)) {
          const comp: string[] = [];
          for (;;) {
            const w = stack.pop()!;
            onStack.delete(w);
            comp.push(w);
            if (w === frame.k) break;
          }
          out.push(comp.reverse());
        }
        work.pop();
        if (work.length > 0) {
          const parent = work[work.length - 1].k;
          low.set(parent, Math.min(low.get(parent)!, low.get(frame.k)!));
        }
      }
    }
  }
  return out;
}

function isCycle(g: DependencyGraph, comp: string[]): boolean {
  return comp.length > 1 || g.edges.get(comp[0])!.some((r) => refKey(r) === comp[0]);
}

/** Every dependency cycle in a set of definitions, each as the properties that take part in it (formula to formula, rollup to its relation and target, across types). */
export function detectCycles(typesOrGraph: TypeDef[] | DependencyGraph): PropertyRef[][] {
  const g = Array.isArray(typesOrGraph) ? buildDependencyGraph(typesOrGraph) : typesOrGraph;
  return components(g).filter((c) => isCycle(g, c)).map((c) => c.map((k) => g.nodes.get(k)!));
}

/** Every property that reads `ref`, directly or through others: what to re-check, or mark broken, when `ref` changes kind, and what the Hub's dependency walk re-materialises. */
export function dependentsOf(graph: DependencyGraph, ref: PropertyRef): PropertyRef[] {
  const reverse = new Map<string, string[]>();
  for (const [k, deps] of graph.edges) for (const d of deps) { const dk = refKey(d); const l = reverse.get(dk); if (l) l.push(k); else reverse.set(dk, [k]); }
  const seen = new Set<string>([refKey(ref)]);
  const out: PropertyRef[] = [];
  const queue = [refKey(ref)];
  while (queue.length > 0) {
    for (const k of reverse.get(queue.shift()!) ?? []) {
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(graph.nodes.get(k)!);
      queue.push(k);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Compilation

export type CompileResult =
  | { ok: true; schema: Schema; errors: SchemaError[] }
  | { ok: false; schema: Schema; errors: SchemaError[] };

/**
 * Compile and validate a whole schema. Every property is checked and the errors are collected per property: a property that depends on
 * a broken one is itself `broken`, never coerced. A dependency cycle makes every property in it a `cycle` error, and a rollup chain longer
 * than `LIMITS.maxRollupDepth` is refused. Compilation is iterative over the dependency order, so schema size cannot exhaust the stack.
 */
export function compileSchema(types: TypeDef[]): CompileResult {
  const schema = new Schema();
  const errors: SchemaError[] = [];
  const defs = new Map<string, Map<string, PropertyDef>>();
  for (const t of types) {
    const m = new Map<string, PropertyDef>();
    for (const p of t.props) {
      if (!validId(p.id)) { errors.push({ code: 'schema', message: 'A property needs an ID', typeId: t.id, prop: String(p.id) }); continue; }
      if (m.has(p.id)) errors.push({ code: 'schema', message: `Duplicate property ID "${p.id}"`, typeId: t.id, prop: p.id });
      else m.set(p.id, p);
    }
    if (defs.has(t.id)) errors.push({ code: 'schema', message: `Duplicate type "${t.id}"`, typeId: t.id, prop: '' });
    else defs.set(t.id, m);
    schema.types.set(t.id, new Map());
  }
  const g = buildDependencyGraph(types);

  const fail1 = (typeId: string, id: string, error: FormulaError): void => {
    schema.failed.set(keyOf(typeId, id), error);
    errors.push({ ...error, typeId, prop: id });
  };

  for (const comp of components(g)) {
    const cyclic = isCycle(g, comp);
    for (const k of comp) {
      const ref = g.nodes.get(k)!;
      const def = defs.get(ref.typeId)!.get(ref.id)!;
      if (cyclic) {
        fail1(ref.typeId, ref.id, { code: 'cycle', message: `Dependency cycle through: ${comp.map((c) => g.nodes.get(c)!.id).join(', ')}` });
        continue;
      }
      const unreadable = g.unreadable.get(k);
      if (unreadable !== undefined) { fail1(ref.typeId, ref.id, unreadable); continue; }
      try {
        schema.types.get(ref.typeId)!.set(ref.id, compileOne(schema, defs, ref.typeId, def));
      } catch (e) {
        if (!(e instanceof Abort)) throw e;
        fail1(ref.typeId, ref.id, e.error);
      }
    }
  }
  return errors.length === 0 ? { ok: true, schema, errors: [] } : { ok: false, schema, errors };
}

function compileOne(schema: Schema, defs: Map<string, Map<string, PropertyDef>>, typeId: string, def: PropertyDef): CompiledProperty {
  const key = keyOf(typeId, def.id);
  const name = typeof def.name === 'string' ? def.name : def.id;
  if (def.kind === 'formula') {
    if (typeof def.expr !== 'string') return fail('schema', `Formula "${name}" has no expression`);
    const res: Resolver = { prop: (id, pos) => schema.resolve(typeId, id, pos) };
    const ck = checkAst(parse(def.expr), res);
    if (ck.ty.t === 'never' || (ck.ty.t === 'list' && ck.ty.of.t === 'never')) return fail('type', 'The formula has no determinate type');
    return { typeId, id: def.id, name, key, kind: 'formula', ty: ck.ty, depth: ck.depth, root: ck.root, volatile: ck.volatile, dependencies: ck.dependencies.map((id) => ({ typeId, id })) };
  }
  if (def.kind === 'rollup') {
    const reverse = def.reverse === true;
    const owner = reverse ? relationOwner(defs, typeId, def.relation) : typeId;
    const rel = schema.resolve(owner, def.relation);
    if (rel.kind !== 'relation') return fail('schema', `Rollup "${name}": "${def.relation}" is not a relation`);
    if (rel.targetType === undefined) return fail('schema', `Rollup "${name}": the relation needs a target type`);
    if (reverse && rel.targetType !== typeId) return fail('schema', `Rollup "${name}": "${def.relation}" does not point at this type`);
    const targetOwner = reverse ? owner : rel.targetType;
    const tgt = schema.resolve(targetOwner, def.target);
    if (!ROLLUP_FNS.has(def.fn)) return fail('schema', `Unknown rollup function "${String(def.fn)}"`);
    if (tgt.kind === 'relation' && def.fn !== 'count') return fail('schema', `Rollup "${name}": cannot aggregate a relation with ${def.fn}`);
    let ty: Ty;
    switch (def.fn) {
      case 'count': ty = NUMBER; break;
      case 'sum': case 'average': case 'min': case 'max':
        if (tgt.ty.t !== 'number') return fail('type', `Rollup "${name}": ${def.fn} needs a number property, not ${tyStr(tgt.ty)}`);
        ty = NUMBER; break;
      case 'percent_checked':
        if (tgt.ty.t !== 'boolean') return fail('type', `Rollup "${name}": percent_checked needs a checkbox property, not ${tyStr(tgt.ty)}`);
        ty = NUMBER; break;
      case 'earliest': case 'latest':
        if (tgt.ty.t !== 'date') return fail('type', `Rollup "${name}": ${def.fn} needs a date property, not ${tyStr(tgt.ty)}`);
        ty = DATE; break;
      default:
        if (tgt.ty.t === 'list') return fail('type', `Rollup "${name}": unique needs a single-value property`);
        ty = listOf(tgt.ty);
    }
    const depth = 1 + tgt.depth;
    if (depth > LIMITS.maxRollupDepth) return fail('rollup-depth', `Rollup "${name}" chains ${depth} rollups; at most ${LIMITS.maxRollupDepth}`);
    return {
      typeId, id: def.id, name, key, kind: 'rollup', ty, depth, volatile: tgt.volatile,
      rollup: { relation: rel, target: tgt, fn: def.fn, ...(reverse ? { reverse: true } : {}) },
      dependencies: [{ typeId: owner, id: def.relation }, { typeId: targetOwner, id: def.target }],
    };
  }
  if (!STORED_KINDS.has(def.kind)) return fail('schema', `Unknown property kind "${String(def.kind)}"`);
  const cp: CompiledProperty = { typeId, id: def.id, name, key, kind: def.kind as PropertyKind, ty: STORED_TY[def.kind], depth: 0, volatile: false, dependencies: [] };
  if (def.kind === 'relation' && def.targetType !== undefined) {
    if (!defs.has(def.targetType)) return fail('schema', `Relation "${name}" targets unknown type "${def.targetType}"`);
    cp.targetType = def.targetType;
  }
  return cp;
}

export type FormulaCompile =
  | { ok: true; property: CompiledProperty; dependencies: string[]; volatile: boolean }
  | { ok: false; error: FormulaError };

/** Parse and type-check a formula of a type against a compiled schema without registering it: what the editor shows while typing, and what a preview evaluates. */
export function compileFormula(schema: Schema, typeId: string, source: string): FormulaCompile {
  try {
    const res: Resolver = { prop: (id, pos) => schema.resolve(typeId, id, pos) };
    const ck = checkAst(parse(source), res);
    if (ck.ty.t === 'never' || (ck.ty.t === 'list' && ck.ty.of.t === 'never')) return { ok: false, error: { code: 'type', message: 'The formula has no determinate type' } };
    const property: CompiledProperty = {
      typeId, id: '', name: '', key: keyOf(typeId, ''), kind: 'formula', ty: ck.ty, depth: ck.depth, root: ck.root, volatile: ck.volatile,
      dependencies: ck.dependencies.map((id) => ({ typeId, id })), anonymous: true,
    };
    return { ok: true, property, dependencies: ck.dependencies, volatile: ck.volatile };
  } catch (e) {
    if (e instanceof Abort) return { ok: false, error: e.error };
    return { ok: false, error: { code: 'internal', message: 'The formula could not be checked' } };
  }
}

export type DefinitionCheck =
  | { ok: true; schema: Schema; property: CompiledProperty; broken: SchemaError[] }
  | { ok: false; error: SchemaError; schema: Schema; errors: SchemaError[] };

/**
 * The save-time gate for one definition: adds it to (or replaces it in) the types and compiles. It is refused when the definition
 * itself has an error (a bad formula, a cycle, a fourth chained rollup). When it is accepted, `broken` lists the other properties that
 * the change leaves broken (for example a property whose kind changed under a formula that reads it); they are never silently coerced.
 */
export function checkDefinition(types: TypeDef[], typeId: string, def: PropertyDef): DefinitionCheck {
  const next: TypeDef[] = types.map((t) => (t.id === typeId ? { id: t.id, props: t.props.some((p) => p.id === def.id) ? t.props.map((p) => (p.id === def.id ? def : p)) : [...t.props, def] } : t));
  if (!next.some((t) => t.id === typeId)) next.push({ id: typeId, props: [def] });
  const before = new Set(compileSchema(types).errors.map((e) => keyOf(e.typeId, e.prop)));
  const r = compileSchema(next);
  const own = r.errors.find((e) => e.typeId === typeId && e.prop === def.id);
  if (own !== undefined) return { ok: false, error: own, schema: r.schema, errors: r.errors };
  const property = r.schema.get(typeId, def.id)!;
  return { ok: true, schema: r.schema, property, broken: r.errors.filter((e) => !before.has(keyOf(e.typeId, e.prop))) };
}
