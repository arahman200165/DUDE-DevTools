import { Component, computed, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ToolShell } from '../../shared/components/tool-shell/tool-shell';
import { analyzePassword, StrengthVerdict } from "@dude-devtools/tool-engine/tools/password-strength-analyzer/password-strength-logic";
import { PasswordField } from '../../shared/components/password-field/password-field';

const VERDICT_LABELS: Record<StrengthVerdict, string> = {
  'very-weak': 'Very weak',
  weak: 'Weak',
  fair: 'Fair',
  good: 'Good',
  strong: 'Strong',
};

const VERDICT_CLASSES: Record<StrengthVerdict, string> = {
  'very-weak': 'border-error/40 bg-error/10 text-error',
  weak: 'border-error/40 bg-error/10 text-error',
  fair: 'border-warning/40 bg-warning/10 text-warning',
  good: 'border-success/40 bg-success/10 text-success',
  strong: 'border-success/40 bg-success/10 text-success',
};

const VERDICT_BAR_WIDTH: Record<StrengthVerdict, string> = {
  'very-weak': '20%',
  weak: '40%',
  fair: '60%',
  good: '80%',
  strong: '100%',
};

/**
 * Deliberately does NOT persist the typed password, even under a `session`
 * policy — a password being analyzed is as sensitive as one being generated
 * or decoded elsewhere in Security (see `jwt.ts`'s and HMAC Generator's key
 * field for the same convention), so it lives in a bare in-memory signal.
 * Nothing is persisted; revealing the password (`app-password-field`) lasts only as long as the field.
 */
@Component({
  selector: 'app-password-strength-analyzer',
  imports: [PasswordField, ToolShell, DecimalPipe],
  templateUrl: './password-strength-analyzer.html',
})
export class PasswordStrengthAnalyzer {

  protected readonly password = signal('');

  protected readonly analysis = computed(() => analyzePassword(this.password()));

  protected readonly verdictLabel = computed(() => VERDICT_LABELS[this.analysis().verdict]);
  protected readonly verdictClasses = computed(() => VERDICT_CLASSES[this.analysis().verdict]);
  protected readonly verdictBarWidth = computed(() => VERDICT_BAR_WIDTH[this.analysis().verdict]);

  protected onPasswordInput(event: Event): void {
    this.password.set((event.target as HTMLInputElement).value);
  }

  protected clear(): void {
    this.password.set('');
  }
}
