import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { GUEST_CONTENT, type GuestFile } from '../guest-content';

type Preview = 'image' | 'audio' | 'video' | 'pdf' | 'none';

/**
 * An item's files (32-SS6, Milestone 1064, PD-277): images, audio and video are shown in the page, a PDF opens its reader, and a download link appears only when the share allows it. Showing is all a
 * guest without download can do; the Hub enforces that, not this page.
 */
@Component({
  selector: 'guest-files',
  imports: [RouterLink],
  template: `
    <h2 class="text-sm font-semibold">Files</h2>
    <ul class="mt-2 divide-y divide-border rounded-sm border border-border bg-panel">
      @for (file of files(); track file.id) {
        <li class="px-3 py-2">
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <span class="text-sm">{{ file.name }}</span>
            <span class="flex flex-wrap items-baseline gap-3 text-xs">
              @if (file.size !== undefined) {
                <span class="text-text-muted">{{ size(file.size) }}</span>
              }
              @if (preview(file) === 'pdf') {
                <a class="text-accent" [routerLink]="content.itemLink(itemId(), 'pdf', file.id)">Open<span class="sr-only"> {{ file.name }}</span></a>
              }
              @if (canDownload() && file.available !== false) {
                <a class="text-accent" [href]="content.downloadUrl(itemId(), file.id)" [attr.download]="file.name">Download<span class="sr-only"> {{ file.name }}</span></a>
              }
            </span>
          </div>
          @if (file.available === false) {
            <p class="mt-1 text-xs text-text-muted">This kind of image is not shown while photo details are removed.</p>
          }
          @switch (preview(file)) {
            @case ('image') {
              <img class="mt-2 max-h-96 max-w-full" [src]="content.viewUrl(itemId(), file.id)" [alt]="file.name" loading="lazy" />
            }
            @case ('audio') {
              <audio class="mt-2 w-full" controls preload="none" [attr.controlslist]="canDownload() ? null : 'nodownload'" [src]="content.viewUrl(itemId(), file.id)" [attr.aria-label]="file.name"></audio>
            }
            @case ('video') {
              <video class="mt-2 max-h-96 max-w-full" controls preload="metadata" [attr.controlslist]="canDownload() ? null : 'nodownload'" [src]="content.viewUrl(itemId(), file.id)" [attr.aria-label]="file.name"></video>
            }
          }
        </li>
      }
    </ul>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestFiles {
  readonly itemId = input.required<string>();
  readonly files = input.required<readonly GuestFile[]>();
  readonly canDownload = input(false);
  protected readonly content = inject(GUEST_CONTENT);

  /** The Hub shows these types in a page and no other (an image is the only one it names a hash for). */
  protected preview(file: GuestFile): Preview {
    if (file.available === false) return 'none';
    const type = file.mediaType.toLowerCase();
    if (file.sha256 !== undefined) return 'image';
    if (type.startsWith('audio/')) return 'audio';
    if (type.startsWith('video/')) return 'video';
    return type === 'application/pdf' ? 'pdf' : 'none';
  }

  protected size(bytes: number): string {
    if (bytes < 1000) return `${bytes} B`;
    if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} kB`;
    return `${(bytes / 1_000_000).toFixed(1)} MB`;
  }
}
