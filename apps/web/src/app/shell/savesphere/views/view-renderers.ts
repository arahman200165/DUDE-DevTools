import type { Type } from '@angular/core';
import { SaveSphereViewBoard } from './savesphere-view-board/savesphere-view-board';
import { SaveSphereViewCalendar } from './savesphere-view-calendar/savesphere-view-calendar';
import { SaveSphereViewGallery } from './savesphere-view-gallery/savesphere-view-gallery';
import { SaveSphereViewRows } from './savesphere-view-rows/savesphere-view-rows';
import { SaveSphereViewTable } from './savesphere-view-table/savesphere-view-table';
import { DEFAULT_VIEW_KIND, type ViewKind } from './view-kinds';

/**
 * The renderers of the registered view kinds (Milestone 1011). A renderer is a component with no inputs: it reads the open view from `SaveSphereViewsStore`. Milestone 1012 added `board`, `calendar` and `gallery`
 * by adding a renderer here and a descriptor in `view-kinds.ts`; the workspace picks the renderer by kind through `rendererFor` and needs no change.
 */
const RENDERERS: Partial<Record<ViewKind, Type<unknown>>> = {
  table: SaveSphereViewTable,
  list: SaveSphereViewRows,
  board: SaveSphereViewBoard,
  calendar: SaveSphereViewCalendar,
  gallery: SaveSphereViewGallery,
};

export const rendererFor = (kind: ViewKind): Type<unknown> => RENDERERS[kind] ?? (RENDERERS[DEFAULT_VIEW_KIND] as Type<unknown>);
