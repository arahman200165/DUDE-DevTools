import type { SaveSphereShareOverviewResponse } from '@dude-devtools/contracts/hub';
import { isShareableItemType } from '@dude-devtools/savesphere/sharing/targets';

/** What is about to happen: items filed or created into notebooks, a notebook moved or made inside one, or notebook items turned into tasks. */
export interface FilingRequest {
  /** The notebooks that are about to gain something. */
  readonly notebookIds: readonly string[];
  /** The types of the items involved; leave out when they are not known (every share of the notebook then counts). */
  readonly itemTypes?: readonly string[];
  /** Only task-list shares matter: the items are already in the notebooks and become tasks. */
  readonly taskListsOnly?: boolean;
  /** What becomes visible, for the question: "these items", "this notebook". */
  readonly what: string;
}

export interface FilingExposure {
  readonly notebookId: string;
  readonly people: boolean;
  readonly link: boolean;
}

/** The notebooks of the request where something becomes visible to someone else. */
export function filingExposure(overview: SaveSphereShareOverviewResponse, request: FilingRequest): FilingExposure[] {
  const types = request.itemTypes;
  // Journal entries, flashcards and vault items are never shared.
  if (types !== undefined && !types.some(isShareableItemType)) return [];
  const tasks = types === undefined || types.includes('task');
  return [...new Set(request.notebookIds)].flatMap((id) => {
    const entry = overview.notebooks.find((n) => n.notebookId === id);
    if (entry === undefined || (entry.tasksOnly && !tasks) || (request.taskListsOnly === true && !entry.tasksOnly)) return [];
    return [{ notebookId: id, people: entry.people, link: entry.link }];
  });
}
