import { parseResurface } from '@dude-devtools/savesphere';
import type { ResurfaceAttr } from '@dude-devtools/savesphere';

/** The stored `items.resurface` text as an attribute (Milestone 1038): total, unreadable text is "no choice". */
export function parseResurfaceText(text: string): ResurfaceAttr {
  try {
    return parseResurface(JSON.parse(text) as unknown);
  } catch {
    return {};
  }
}
