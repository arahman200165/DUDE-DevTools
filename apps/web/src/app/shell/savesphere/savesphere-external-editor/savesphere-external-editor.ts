import { Component, DestroyRef, Injector, computed, effect, inject, input, signal } from '@angular/core';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { describeEditorSession, editorErrorText } from '../../../core/savesphere/editor-session/editor-session-rules';
import type { ExternalEditorService } from '../../../core/savesphere/editor-session/editor-session.service';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';

/**
 * Open in external editor (32-SS3, Milestone 921, PD-196): a small action and a session indicator on a note's detail, shown only where the desktop bridge has `savesphereEditor` (Windows desktop builds;
 * nothing renders on Pages, standalone web, Hub web or an older desktop). The action opens a Markdown copy in the default app; the indicator says, in a glyph AND a word, that the note is being edited
 * there and changes sync back, or that it needs attention (a closed reason, never a path or content), with Stop editing (and, when a save is held only by the copy, a second step that says it discards it).
 * A polite live region announces each state change. The session service is a lazy chunk (it loads Yjs and the mirror's handler on first use); closing the note stops its session. The component holds no path:
 * it knows an item id.
 */
@Component({
  selector: 'app-savesphere-external-editor',
  imports: [StatusGlyph],
  templateUrl: './savesphere-external-editor.html',
})
export class SaveSphereExternalEditor {
  readonly itemId = input.required<string>();
  /** A trashed item cannot be opened. */
  readonly editable = input(true);

  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly service = signal<ExternalEditorService | null>(null);
  /** The lazy session service, once: a click that arrives before the chunk does waits for it instead of being dropped. */
  private loading: Promise<ExternalEditorService | null> = Promise.resolve(null);
  protected readonly available = inject(PLATFORM_BRIDGE).get()?.savesphereEditor !== undefined;
  protected readonly busy = signal(false);
  protected readonly notice = signal<string | null>(null);

  protected readonly indicator = computed(() => {
    const service = this.service();
    if (service === null) return null;
    const id = this.itemId();
    const state = service.stopStateFor(id);
    return describeEditorSession(service.sessionFor(id), { stopping: state === 'stopping', stopRefused: state === 'refused', now: Date.now() });
  });

  constructor() {
    if (this.available) {
      this.loading = import('../../../core/savesphere/editor-session/editor-session.service')
        .then(({ ExternalEditorService }) => {
          const service = this.injector.get(ExternalEditorService);
          void service.start();
          this.service.set(service);
          return service;
        })
        .catch(() => null);
    }
    // The note was closed (or another note opened in its place): the session of the previous one ends.
    effect((onCleanup) => {
      const id = this.itemId();
      onCleanup(() => { void this.service()?.closed(id); });
    });
  }

  protected async open(): Promise<void> {
    if (this.busy()) return;
    const id = this.itemId();
    this.busy.set(true);
    this.notice.set(null);
    try {
      const service = await this.loading;
      // The note may have been closed or replaced while the service loaded: nothing is opened for a note that is not on screen.
      if (service === null || this.destroyRef.destroyed || this.itemId() !== id) return;
      const result = await service.open(id);
      if (!result.ok) this.notice.set(editorErrorText(result.code));
    } finally { this.busy.set(false); }
  }

  protected async stop(): Promise<void> {
    const service = this.service();
    if (service === null || this.busy()) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      await service.stop(this.itemId(), service.stopStateFor(this.itemId()) === 'refused');
    } finally { this.busy.set(false); }
  }
}
