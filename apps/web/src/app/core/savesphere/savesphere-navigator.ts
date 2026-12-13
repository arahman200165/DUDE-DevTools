import { Injectable, Injector, inject } from '@angular/core';
import { Router } from '@angular/router';
import type { SaveSphereFilters } from './savesphere-filters';

/**
 * How code outside `shell/savesphere/` (Home panels, the palette) opens SaveSphere on a chosen slice. The list page keeps its filters in `SaveSphereStore`
 * (not in the address), so a link has to set them: `openLibrary` lays `patch` over the default filters, then navigates to `/savesphere`. The store is loaded
 * on demand (its code stays out of the eager chunk, like the rest of the destination), and nothing here is asked on startup.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereNavigator {
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);

  private async store() {
    const { SaveSphereStore } = await import('./savesphere.store');
    return this.injector.get(SaveSphereStore);
  }

  /** The library on a slice (`{}` is the default Library view with the Needs review list on top). With `search` the query is run; `focusSearch` puts the cursor in the search box. */
  async openLibrary(patch: Partial<SaveSphereFilters> = {}, options: { readonly search?: string; readonly focusSearch?: boolean } = {}): Promise<void> {
    const store = await this.store();
    store.showLibrary(patch, options.search);
    if (options.focusSearch === true) store.requestSearchFocus();
    await this.router.navigate(['/savesphere']);
  }

  async openItem(id: string): Promise<void> {
    await this.router.navigate(['/savesphere', id]);
  }

  /** The Hub's own capture page (the full-page form the bookmarklet and the palette use); its text box takes the focus when it opens. */
  async openCapture(): Promise<void> {
    await this.router.navigate(['/savesphere/capture']);
  }

  /** Creates an empty note (the owner asked for it by choosing the command) and opens it. A refusal is worded in the list's own notice. */
  async createNote(): Promise<void> {
    const store = await this.store();
    const item = await store.createNote();
    if (item !== null) await this.router.navigate(['/savesphere', item.id]);
    else await this.router.navigate(['/savesphere']);
  }

  /** The canvas page of a canvas item (Milestone 994). */
  async openCanvas(id: string, query: { readonly element?: string } = {}): Promise<void> {
    await this.router.navigate(['/savesphere', id, 'canvas'], query.element === undefined ? {} : { queryParams: { element: query.element } });
  }

  /** Creates an empty canvas (the owner chose the command) and opens it. A refusal is worded in the list's own notice. */
  async createCanvas(): Promise<void> {
    const store = await this.store();
    const item = await store.createCanvas();
    if (item !== null) await this.router.navigate(['/savesphere', item.id, 'canvas']);
    else await this.router.navigate(['/savesphere']);
  }
}
