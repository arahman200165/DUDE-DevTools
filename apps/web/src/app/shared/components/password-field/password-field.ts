import { AfterContentChecked, Component, DestroyRef, ElementRef, inject, input, signal } from '@angular/core';

/**
 * The one masked-entry primitive: wraps an `<input type="password">` (projected, so its bindings, template ref and `autocomplete` stay with the caller)
 * and adds a show/hide eye button. A bare `type="password"` input anywhere else fails `password-field.spec.ts`.
 *
 * Hidden by default, and hidden again when the field is cleared, when its form is submitted or reset, or when Enter is pressed in it. `hideOnBlur` and
 * `revealMs` add the stricter vault behaviour. Nothing is stored: the revealed state lives only as long as the field.
 *
 * The input is not stretched by this component (add `min-w-0 flex-1` for a fill-width field), and a wrapping `<label>` must not contain the button:
 * use `<label for>` beside `<app-password-field>`.
 */
@Component({
  selector: 'app-password-field',
  host: {
    class: 'flex min-w-0 items-center gap-1',
    '(input)': 'sync()',
    '(keydown.enter)': 'onEnter($event)',
    '(focusout)': 'onFocusOut($event)',
  },
  template: `
    <ng-content />
    <button
      type="button"
      class="shrink-0 rounded-sm border border-border p-1 text-text-muted hover:bg-panel-elevated hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      [attr.aria-label]="'Show ' + label()"
      [attr.aria-pressed]="shown()"
      [attr.title]="(shown() ? 'Hide ' : 'Show ') + label()"
      [attr.data-testid]="buttonTestId()"
      (mousedown)="$event.preventDefault()"
      (click)="toggle()"
    >
      <svg class="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
        <path d="M1.25 8S3.75 3.5 8 3.5 14.75 8 14.75 8 12.25 12.5 8 12.5 1.25 8 1.25 8Z" />
        <circle cx="8" cy="8" r="2" />
        @if (shown()) {
          <path d="M2.5 13.5l11-11" />
        }
      </svg>
    </button>
  `,
})
export class PasswordField implements AfterContentChecked {
  /** What the button reveals, for its name: "password", "API key", "passphrase". */
  readonly label = input('password');
  readonly hideOnBlur = input(false);
  /** Hide again after this many milliseconds; 0 keeps it shown. */
  readonly revealMs = input(0);
  readonly buttonTestId = input<string>();

  protected readonly shown = signal(false);
  private readonly host: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private lastValue = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private form: HTMLFormElement | null = null;
  private readonly conceal = (): void => this.hide();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.release());
  }

  /** Catches a value cleared by the owner (a binding or `input.value = ''`), which fires no event. */
  ngAfterContentChecked(): void {
    this.sync();
  }

  protected sync(): void {
    const value = this.field()?.value ?? '';
    if (value === '' && this.lastValue !== '') this.hide();
    this.lastValue = value;
  }

  protected toggle(): void {
    const field = this.field();
    if (this.shown() || !field) {
      this.hide();
      return;
    }
    this.lastValue = field.value;
    field.spellcheck = false;
    field.setAttribute('autocapitalize', 'off');
    field.type = 'text';
    this.shown.set(true);
    this.form = field.form;
    this.form?.addEventListener('submit', this.conceal);
    this.form?.addEventListener('reset', this.conceal);
    if (this.revealMs() > 0) this.timer = setTimeout(this.conceal, this.revealMs());
  }

  protected onEnter(event: Event): void {
    if (event.target === this.field()) this.hide();
  }

  protected onFocusOut(event: FocusEvent): void {
    if (this.hideOnBlur() && !this.host.contains(event.relatedTarget as Node | null)) this.hide();
  }

  private hide(): void {
    this.release();
    const field = this.field();
    if (field) field.type = 'password';
    this.shown.set(false);
  }

  private release(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.form?.removeEventListener('submit', this.conceal);
    this.form?.removeEventListener('reset', this.conceal);
    this.form = null;
  }

  private field(): HTMLInputElement | null {
    return this.host.querySelector('input');
  }
}
