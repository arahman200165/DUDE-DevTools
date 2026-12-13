// Synthetic dataset, schema and page/scan cases shared by the Node and Chromium benchmarks. Runs in both (no Node imports).
import { compileSchema } from '../src/compile.ts';
import type { TypeDef } from '../src/compile.ts';
import type { ItemRec } from '../src/memory-source.ts';

export const SEED = 1001;
export const COUNTS = { task: 40_000, project: 2_000, person: 3_000, note: 5_000 } as const;
/** Fixed "now" for every run: 2026-12-13T10:30:00Z. */
export const NOW = Date.UTC(2026, 11, 13, 10, 30, 0);

export const SCHEMA_DEFS: TypeDef[] = [
  { id: 'task', props: [
    { name: 'title', kind: 'text' }, { name: 'status', kind: 'select' }, { name: 'estimate', kind: 'number' }, { name: 'due', kind: 'date' },
    { name: 'done', kind: 'checkbox' }, { name: 'tags', kind: 'multi-select' }, { name: 'project', kind: 'relation', targetType: 'project' }, { name: 'assignee', kind: 'relation', targetType: 'person' },
    { name: 'rank', kind: 'formula', expr: 'if(prop("done"), 0, round(prop("estimate") * 2 + length(prop("tags")) * 3 + if(prop("status") == "blocked", 10, 0), 1))' },
    { name: 'urgency', kind: 'formula', expr: 'if(prop("done"), 0, max(0, 30 - dateBetween(prop("due"), today(), "days")))' },
    { name: 'projBudget', kind: 'rollup', relation: 'project', target: 'budget', fn: 'sum' },
    { name: 'projPct', kind: 'rollup', relation: 'project', target: 'pct', fn: 'sum' },
  ] },
  { id: 'project', props: [
    { name: 'name', kind: 'text' }, { name: 'status', kind: 'select' }, { name: 'budget', kind: 'number' }, { name: 'start', kind: 'date' }, { name: 'due', kind: 'date' },
    { name: 'tags', kind: 'multi-select' }, { name: 'owner', kind: 'relation', targetType: 'person' }, { name: 'tasks', kind: 'relation', targetType: 'task' },
    { name: 'total', kind: 'rollup', relation: 'tasks', target: 'estimate', fn: 'sum' },
    { name: 'pct', kind: 'rollup', relation: 'tasks', target: 'done', fn: 'percent_checked' },
    { name: 'latest', kind: 'rollup', relation: 'tasks', target: 'due', fn: 'latest' },
    { name: 'rank', kind: 'formula', expr: 'round(prop("total") / (prop("budget") + 1) * 100, 2)' },
  ] },
  { id: 'person', props: [
    { name: 'name', kind: 'text' }, { name: 'email', kind: 'text' }, { name: 'org', kind: 'text' }, { name: 'birthday', kind: 'date' }, { name: 'role', kind: 'select' },
    { name: 'skills', kind: 'multi-select' }, { name: 'manager', kind: 'relation', targetType: 'person' }, { name: 'projects', kind: 'relation', targetType: 'project' },
    { name: 'load', kind: 'rollup', relation: 'projects', target: 'total', fn: 'sum' },
    { name: 'rank', kind: 'formula', expr: 'round(prop("load") / (length(prop("projects")) + 1), 1)' },
  ] },
  { id: 'note', props: [
    { name: 'title', kind: 'text' }, { name: 'tags', kind: 'multi-select' }, { name: 'rating', kind: 'number' }, { name: 'created', kind: 'date' },
    { name: 'archived', kind: 'checkbox' }, { name: 'related', kind: 'relation', targetType: 'note' },
    { name: 'rank', kind: 'formula', expr: 'prop("rating") * 10 + length(prop("related")) - if(prop("archived"), 50, 0)' },
  ] },
];

function mulberry32(a: number): () => number {
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export interface Dataset {
  items: ItemRec[];
  byType: Record<string, string[]>;
  /** Project IDs ordered by number of tasks, largest first. */
  projectsBySize: string[];
  stats: Record<string, number | Record<string, number>>;
}

export function buildDataset(seed = SEED): Dataset {
  const rnd = mulberry32(seed);
  const used = new Set<string>();
  const newId = (): string => { for (;;) { let s = ''; for (let i = 0; i < 26; i++) s += B32[Math.floor(rnd() * 32)]; if (!used.has(s)) { used.add(s); return s; } } };
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const date = (y0: number): string => new Date(Date.UTC(y0 + Math.floor(rnd() * 3), Math.floor(rnd() * 12), 1 + Math.floor(rnd() * 28))).toISOString();
  const STATUS = ['todo', 'doing', 'done', 'blocked', 'review'];
  const TAGS = Array.from({ length: 40 }, (_, i) => 'tag' + i);
  const WORDS = ['write', 'ship', 'review', 'fix', 'plan', 'draft', 'sync', 'test', 'design', 'merge', 'deploy', 'clean'];
  const title = (): string => Array.from({ length: 2 + Math.floor(rnd() * 5) }, () => pick(WORDS)).join(' ');
  const tags = (max: number): string[] => { const n = Math.floor(rnd() * (max + 1)); const s = new Set<string>(); for (let i = 0; i < n; i++) s.add(pick(TAGS)); return [...s]; };

  const ids = { task: [] as string[], project: [] as string[], person: [] as string[], note: [] as string[] };
  for (const t of ['task', 'project', 'person', 'note'] as const) for (let i = 0; i < COUNTS[t]; i++) ids[t].push(newId());

  // Project sizes: Zipf (s = 1) capped at 1,000 tasks, scaled to sum to exactly 40,000.
  const P = COUNTS.project;
  const weights = Array.from({ length: P }, (_, i) => 1 / (i + 1));
  const sumW = weights.reduce((a, b) => a + b, 0);
  const sizesFor = (scale: number): number[] => weights.map((w) => Math.max(1, Math.min(1000, Math.round((w / sumW) * scale))));
  let lo = 1, hi = 400_000;
  for (let k = 0; k < 60; k++) { const mid = (lo + hi) / 2; if (sizesFor(mid).reduce((a, b) => a + b, 0) < COUNTS.task) lo = mid; else hi = mid; }
  const sizes = sizesFor(hi);
  let diff = COUNTS.task - sizes.reduce((a, b) => a + b, 0);
  for (let i = P - 1; diff !== 0; i = (i - 1 + P) % P) { if (diff > 0 && sizes[i]! < 1000) { sizes[i]!++; diff--; } else if (diff < 0 && sizes[i]! > 1) { sizes[i]!--; diff++; } }
  const shuffled = [...ids.task];
  for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!]; }
  const projTasks: string[][] = [];
  const taskProject = new Map<string, string>();
  let off = 0;
  for (let p = 0; p < P; p++) { const slice = shuffled.slice(off, off + sizes[p]!); off += sizes[p]!; projTasks.push(slice); for (const t of slice) taskProject.set(t, ids.project[p]!); }

  // People on projects: 1 to 6 members per project, Zipf-skewed toward a few busy people.
  const personWeights = Array.from({ length: COUNTS.person }, (_, i) => 1 / Math.pow(i + 1, 0.7));
  const pw = personWeights.reduce((a, b) => a + b, 0);
  const cum: number[] = [];
  let acc = 0;
  for (let i = 0; i < personWeights.length; i++) { acc += personWeights[i]! / pw; cum.push(acc); }
  const pickPerson = (): number => { const r = rnd(); let a = 0, b = cum.length - 1; while (a < b) { const m = (a + b) >> 1; if (cum[m]! < r) a = m + 1; else b = m; } return a; };
  const personProjects: Set<string>[] = Array.from({ length: COUNTS.person }, () => new Set());
  const projOwner: string[] = [];
  for (let p = 0; p < P; p++) {
    const members = 1 + Math.floor(rnd() * 6);
    for (let m = 0; m < members; m++) { const pi = pickPerson(); personProjects[pi]!.add(ids.project[p]!); if (m === 0) projOwner[p] = ids.person[pi]!; }
  }

  const items: ItemRec[] = [];
  for (const id of ids.task) {
    items.push({ id, type: 'task', v: {
      title: title(), status: pick(STATUS), estimate: rnd() < 0.05 ? null : Math.floor(rnd() * 80) / 2, due: rnd() < 0.1 ? null : date(2026), done: rnd() < 0.4, tags: tags(4),
    }, r: { project: [taskProject.get(id)!], assignee: [pick(ids.person)] } });
  }
  for (let p = 0; p < P; p++) {
    items.push({ id: ids.project[p]!, type: 'project', v: { name: title(), status: pick(STATUS), budget: Math.floor(rnd() * 2000), start: date(2025), due: date(2026), tags: tags(3) },
      r: { owner: [projOwner[p]!], tasks: projTasks[p]! } });
  }
  for (let i = 0; i < COUNTS.person; i++) {
    items.push({ id: ids.person[i]!, type: 'person', v: { name: title(), email: `p${i}@example.test`, org: pick(WORDS), birthday: date(1970), role: pick(['dev', 'pm', 'design', 'ops']), skills: tags(5) },
      r: { manager: [pick(ids.person)], projects: [...personProjects[i]!].slice(0, 100) } });
  }
  for (const id of ids.note) {
    const n = Math.floor(rnd() * 21);
    items.push({ id, type: 'note', v: { title: title(), tags: tags(6), rating: Math.floor(rnd() * 11), created: date(2024), archived: rnd() < 0.2 }, r: { related: [...new Set(Array.from({ length: n }, () => pick(ids.note)))] } });
  }
  const byType: Record<string, string[]> = ids;
  const projectsBySize = ids.project.map((id, i) => ({ id, n: sizes[i]! })).sort((a, b) => b.n - a.n).map((x) => x.id);
  const sorted = [...sizes].sort((a, b) => a - b);
  const pers = personProjects.map((s) => Math.min(100, s.size)).sort((a, b) => a - b);
  const stats = {
    items: items.length,
    perType: { task: COUNTS.task, project: COUNTS.project, person: COUNTS.person, note: COUNTS.note },
    tasksPerProject: { min: sorted[0]!, p50: sorted[sorted.length >> 1]!, p95: sorted[Math.floor(sorted.length * 0.95)]!, max: sorted[sorted.length - 1]!, projectsAt1000: sizes.filter((x) => x === 1000).length, projectsOver100: sizes.filter((x) => x > 100).length },
    projectsPerPerson: { min: pers[0]!, p50: pers[pers.length >> 1]!, p95: pers[Math.floor(pers.length * 0.95)]!, max: pers[pers.length - 1]! },
    storedPropsPerType: { task: 8, project: 8, person: 8, note: 6 },
    linkRows: items.reduce((a, it) => a + Object.values(it.r).reduce((x, y) => x + y.length, 0), 0),
  };
  return { items, byType, projectsBySize, stats };
}

export function compile(): ReturnType<typeof compileSchema> {
  return compileSchema(SCHEMA_DEFS);
}

/** A table page: the row IDs and the columns evaluated per row. */
export interface PageCase { name: string; type: string; ids: string[]; columns: string[] }

export function pageCases(ds: Dataset): PageCase[] {
  const rnd = mulberry32(SEED + 7);
  const sample = (xs: string[], n: number): string[] => { const out = new Set<string>(); while (out.size < n) out.add(xs[Math.floor(rnd() * xs.length)]!); return [...out]; };
  const big = new Set(ds.projectsBySize.slice(0, 20));
  const taskIdsInBig = ds.items.filter((i) => i.type === 'task' && big.has(i.r.project![0]!)).map((i) => i.id);
  return [
    { name: 'project-page-random-200', type: 'project', ids: sample(ds.byType.project!, 200), columns: ['rank', 'pct'] },
    { name: 'project-page-largest-200', type: 'project', ids: ds.projectsBySize.slice(0, 200), columns: ['rank', 'pct'] },
    { name: 'task-page-random-200', type: 'task', ids: sample(ds.byType.task!, 200), columns: ['rank', 'projPct'] },
    { name: 'task-page-in-largest-20-projects', type: 'task', ids: sample(taskIdsInBig, 200), columns: ['rank', 'projPct'] },
  ];
}

export function pct(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i]!;
}
export const r3 = (x: number): number => Math.round(x * 1000) / 1000;
