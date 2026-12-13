import { Injectable, TemplateRef, computed, signal } from '@angular/core';

/** What a page puts in the top bar's page zone (PD-241). Templates are rendered by `TopBar`, in the registering page's injector context. */
export interface PageHeader {
  readonly title: string;
  /** Leading glyph (a tool's category icon). */
  readonly icon?: TemplateRef<unknown> | null;
  /** Small status chips next to the title (a tool's security and maturity badges). Hidden when the bar is narrow. */
  readonly chips?: TemplateRef<unknown> | null;
  /** The page's own actions, right-aligned in the zone. */
  readonly actions?: TemplateRef<unknown> | null;
}

/**
 * The page header slot of the persistent top bar (PD-241). One page at a time owns it: a direct tool route (`ToolShell` outside Workspace) or a
 * shell page through `<app-page-header>`. The owner token makes `clear` a no-op for a page that was replaced before it was destroyed, so a late
 * teardown can never blank the next page's header. A route that registers nothing shows the bar's fallback title.
 */
@Injectable({ providedIn: 'root' })
export class PageHeaderService {
  private readonly entry = signal<{ owner: object; header: PageHeader } | null>(null);
  readonly header = computed(() => this.entry()?.header ?? null);

  register(owner: object, header: PageHeader): void {
    this.entry.set({ owner, header });
  }

  clear(owner: object): void {
    if (this.entry()?.owner === owner) this.entry.set(null);
  }
}
