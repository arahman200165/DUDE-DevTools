import { Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { SaveSphereTypeIcon } from '../../types/savesphere-type-icon/savesphere-type-icon';
import { SaveSphereGalleryCovers } from '../gallery-covers.service';
import { coverUrlOf, needsAttachments } from '../gallery-model';

/**
 * The picture of a gallery card (32-SS5, Milestone 1012; PD-246): the cover property's image address when the item has one, else the item's first image attachment (read with the owner's session as an object URL,
 * and only once the card scrolls into view), else a placeholder with the type's icon. The image is `loading="lazy"` with the item's title as its alt text, carries no referrer, and falls back to the placeholder
 * if it cannot be loaded. Never an error state: a picture that is not there is just the icon.
 */
@Component({
  selector: 'app-savesphere-gallery-cover',
  imports: [SaveSphereTypeIcon],
  host: { class: 'block' },
  template: `
    <div class="flex h-28 items-center justify-center overflow-hidden rounded-sm border border-border bg-panel" data-testid="savesphere-gallery-cover">
      @if (src(); as source) {
        <img class="size-full object-cover" [src]="source" [alt]="alt()" loading="lazy" decoding="async" referrerpolicy="no-referrer" (error)="broken.set(true)" />
      } @else {
        <span class="flex flex-col items-center gap-1 text-text-muted" data-testid="savesphere-gallery-placeholder">
          <app-savesphere-type-icon [icon]="icon()" />
        </span>
      }
    </div>
  `,
})
export class SaveSphereGalleryCover {
  private readonly covers = inject(SaveSphereGalleryCovers);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly itemId = input.required<string>();
  readonly title = input.required<string>();
  readonly icon = input.required<string>();
  /** The cover property's value, when the view has one. */
  readonly coverValue = input<unknown>(null);

  protected readonly broken = signal(false);
  private readonly visible = signal(typeof IntersectionObserver === 'undefined');
  private readonly fetched = signal<string | null>(null);

  protected readonly alt = computed(() => (this.title().trim() === '' ? 'Untitled' : this.title()));
  protected readonly src = computed(() => {
    if (this.broken()) return null;
    return coverUrlOf(this.coverValue()) ?? this.fetched();
  });

  constructor() {
    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          this.visible.set(true);
          observer.disconnect();
        }
      });
      observer.observe(this.host.nativeElement);
      inject(DestroyRef).onDestroy(() => observer.disconnect());
    }
    effect(() => {
      const id = this.itemId();
      if (!this.visible() || !needsAttachments(this.coverValue())) return;
      untracked(() => {
        void this.covers.coverOf(id).then((cover) => {
          if (this.itemId() === id) this.fetched.set(cover?.url ?? null);
        });
      });
    });
  }
}
