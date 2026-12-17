import { Directive, ElementRef, effect, inject, input } from '@angular/core';
import { SaveSphereMediaRegistry } from '../../../core/savesphere/savesphere-media-registry';

/**
 * Marks an `<audio>` or `<video>` as the player of one attachment (32-SS5, Milestone 1030), so the transcript panel can seek it and highlight the segment being played. It adds nothing to the element.
 */
@Directive({ selector: 'audio[appMediaPlayer], video[appMediaPlayer]' })
export class SaveSphereMediaPlayer {
  private readonly registry = inject(SaveSphereMediaRegistry);
  private readonly element = inject<ElementRef<HTMLMediaElement>>(ElementRef).nativeElement;

  readonly appMediaPlayer = input.required<string>();

  constructor() {
    effect((onCleanup) => {
      const id = this.appMediaPlayer();
      this.registry.register(id, this.element);
      onCleanup(() => this.registry.unregister(id, this.element));
    });
  }
}
