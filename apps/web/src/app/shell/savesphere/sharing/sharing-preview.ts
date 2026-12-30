import type { SaveSphereQueryResult, SaveSphereShareTarget } from '@dude-devtools/contracts/hub';
import { isShareableItemType } from '@dude-devtools/savesphere/sharing/targets';
import { itemTitle } from '../../../core/savesphere/savesphere-view-model';
import type { SharePreview } from './sharing.port';

const PREVIEW_PAGE = 100;
const PREVIEW_PAGES = 10;
const PREVIEW_TITLES = 10;

export type PreviewPage = { cursor: string | null; pageSize: number };

/** What a view or saved search target matches now, over either host's evaluate call; null for a target that is not a query. */
export async function sharePreview(
  target: SaveSphereShareTarget,
  evaluate: (kind: 'view' | 'saved-search', id: string, page: PreviewPage) => Promise<SaveSphereQueryResult>,
): Promise<SharePreview | null> {
  const viewId = target.kind === 'view' || (target.kind === 'task-list' && target.source === 'view') ? target.id : null;
  if (viewId === null && target.kind !== 'saved-search') return null;
  let cursor: string | null = null;
  let count = 0;
  let truncated = false;
  const titles: string[] = [];
  for (let page = 0; page < PREVIEW_PAGES; page++) {
    const result: SaveSphereQueryResult = await evaluate(viewId !== null ? 'view' : 'saved-search', viewId ?? target.id, { cursor, pageSize: PREVIEW_PAGE });
    // What a share never reaches (PD-271) is left out of the count.
    for (const { item } of result.rows) {
      if (item.trashedAt !== null || !isShareableItemType(item.type)) continue;
      count++;
      if (titles.length < PREVIEW_TITLES) titles.push(itemTitle(item));
    }
    truncated ||= result.truncated;
    cursor = result.nextCursor;
    if (cursor === null) break;
  }
  return { count, more: cursor !== null || truncated, titles };
}
