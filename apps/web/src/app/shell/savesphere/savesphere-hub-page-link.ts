import { Component, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ExternalLinkService } from '../../core/platform/external-link.service';
import { PLATFORM_BRIDGE } from '../../core/platform/platform-bridge.adapter';
import { PlatformService } from '../../core/platform/platform.service';

export type HubOnlyPage = 'ai' | 'processing';

const WHERE: Record<HubOnlyPage, string> = { ai: 'AI settings', processing: 'Processing' };

/**
 * A link to a SaveSphere page only the Hub web app has (AI settings and Processing, PD-289; 32-SS6, Milestone 1100). In the Hub web app it is a router link. A desktop cannot show the page, so it opens it on the
 * paired Hub in the browser, and says where to find it when there is no address or the browser would not open.
 */
@Component({
  selector: 'app-savesphere-hub-page-link',
  imports: [RouterLink],
  template: `
    @if (desktop) {
      <button type="button" class="text-accent underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" [attr.data-testid]="testId()" (click)="open()">{{ label() }} (opens in your browser)</button>
      @if (explain()) {
        <span class="text-text" role="status" data-testid="savesphere-hub-page-explain"> {{ where() }} is on your Hub's web page: open your Hub in a browser, then SaveSphere, {{ where() }}.</span>
      }
    } @else {
      <a [routerLink]="'/savesphere/' + page()" class="text-accent underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" [attr.data-testid]="testId()">{{ label() }}</a>
    }
  `,
})
export class SaveSphereHubPageLink {
  readonly page = input<HubOnlyPage>('ai');
  readonly label = input.required<string>();
  readonly testId = input<string | null>(null);

  protected readonly desktop = inject(PlatformService).hostKind === 'desktop';
  protected readonly explain = signal(false);
  private readonly bridge = inject(PLATFORM_BRIDGE);
  private readonly external = inject(ExternalLinkService);

  protected where(): string {
    return WHERE[this.page()];
  }

  protected async open(): Promise<void> {
    this.explain.set(false);
    try {
      const status = await this.bridge.get()?.hub?.status();
      const origin = status?.ok ? status.result.hubUrl : null;
      if (origin === null || !(await this.external.open(`${origin.replace(/\/$/, '')}/savesphere/${this.page()}`)).ok) this.explain.set(true);
    } catch {
      this.explain.set(true);
    }
  }
}
