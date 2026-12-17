import { AfterViewInit, Component, ElementRef, computed, input, output, viewChild } from '@angular/core';
import { endpointConfirmExpired, endpointConsequence } from './ai-settings-view';
import type { EndpointFlow } from './ai-settings-view';

/**
 * The second step of adding a local AI endpoint outside the private range (32-SS5, Milestone 1033, PD-253): a confirm panel that names the EXACT host and port and the consequence. Focus moves to the panel when it
 * opens so a keyboard or screen-reader user lands on it; Escape cancels. "Confirm" is disabled once the single-use 60-second token has expired.
 */
@Component({
  selector: 'app-ai-endpoint-confirm',
  template: `
    <div #panel tabindex="-1" role="alertdialog" aria-labelledby="ai-endpoint-confirm-h" aria-describedby="ai-endpoint-confirm-d" class="flex flex-col gap-1 rounded-sm border border-warning bg-panel p-2 text-ui focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      data-testid="ai-endpoint-confirm" (keydown.escape)="cancelled.emit()">
      <h3 id="ai-endpoint-confirm-h" class="font-semibold text-text">Allow a host outside your private network?</h3>
      <p class="text-text" data-testid="ai-endpoint-confirm-target">Host <span class="font-mono font-semibold">{{ flow().host }}</span>, port <span class="font-mono font-semibold">{{ flow().port }}</span></p>
      <p id="ai-endpoint-confirm-d" class="text-text-muted" data-testid="ai-endpoint-confirm-consequence">{{ consequence() }}</p>
      @if (expired()) { <p class="text-text" role="status" data-testid="ai-endpoint-confirm-expired">This confirmation expired. Cancel and add the provider again.</p> }
      <div class="flex gap-2">
        <button type="button" class="rounded-sm border border-warning px-3 py-0.5 font-semibold text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
          data-testid="ai-endpoint-confirm-apply" [disabled]="expired() || busy()" (click)="confirmed.emit()">Allow {{ flow().host }}</button>
        <button type="button" class="rounded-sm border border-border px-3 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="ai-endpoint-confirm-cancel" (click)="cancelled.emit()">Cancel</button>
      </div>
    </div>
  `,
})
export class AiEndpointConfirm implements AfterViewInit {
  readonly flow = input.required<Extract<EndpointFlow, { state: 'confirming' }>>();
  readonly busy = input(false);
  /** The time the expiry is judged against; the page passes a ticking value, a spec a fixed one. */
  readonly nowMs = input(Date.now());
  readonly confirmed = output<void>();
  readonly cancelled = output<void>();
  private readonly panel = viewChild.required<ElementRef<HTMLElement>>('panel');

  protected readonly consequence = computed(() => endpointConsequence(this.flow().host, this.flow().port, this.flow().plaintext));
  protected readonly expired = computed(() => endpointConfirmExpired(this.flow(), this.nowMs()));

  ngAfterViewInit(): void {
    this.panel().nativeElement.focus();
  }
}
