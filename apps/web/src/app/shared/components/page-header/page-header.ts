import { Component, OnDestroy, TemplateRef, effect, inject, input, viewChild } from '@angular/core';
import { PageHeaderService } from '../../../core/page-header/page-header.service';

/**
 * A shell page's entry in the top bar (PD-241): `<app-page-header title="History"><button>…</button></app-page-header>`. The projected content becomes
 * the page's actions, rendered by the bar instead of in the page body; the element itself draws nothing. Replaces the page's own `<h1>`.
 */
@Component({
  selector: 'app-page-header',
  template: `<ng-template #actions><ng-content /></ng-template>`,
  host: { class: 'hidden' },
})
export class PageHeaderEntry implements OnDestroy {
  private readonly service = inject(PageHeaderService);
  readonly title = input.required<string>();
  private readonly actions = viewChild.required<TemplateRef<unknown>>('actions');

  constructor() {
    effect(() => this.service.register(this, { title: this.title(), actions: this.actions() }));
  }

  ngOnDestroy(): void {
    this.service.clear(this);
  }
}
