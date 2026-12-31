import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PasswordField } from './password-field';

@Component({
  imports: [PasswordField],
  template: `
    <form (submit)="$event.preventDefault()">
      <app-password-field label="API key" [revealMs]="revealMs">
        <input type="password" autocomplete="new-password" [value]="value()" (input)="value.set($any($event.target).value)" />
      </app-password-field>
    </form>
  `,
})
class Host {
  readonly value = signal('');
  revealMs = 0;
}

describe('PasswordField', () => {
  function setup(revealMs = 0) {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.revealMs = revealMs;
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const input = el.querySelector('input') as HTMLInputElement;
    const button = el.querySelector('button') as HTMLButtonElement;
    const type = (text: string) => {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
    };
    const press = () => {
      button.click();
      fixture.detectChanges();
    };
    return { fixture, el, input, button, type, press };
  }

  it('is hidden by default and toggles with a named, pressed button', () => {
    const { input, button, type, press } = setup();
    type('hunter2');
    expect(input.type).toBe('password');
    expect(button.type).toBe('button');
    expect(button.getAttribute('aria-label')).toBe('Show API key');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    press();
    expect(input.type).toBe('text');
    expect(input.value).toBe('hunter2');
    expect(input.getAttribute('autocomplete')).toBe('new-password');
    expect(button.getAttribute('aria-pressed')).toBe('true');
    press();
    expect(input.type).toBe('password');
  });

  it('hides again when the form is submitted or Enter is pressed', () => {
    const { el, input, type, press, fixture } = setup();
    type('hunter2');
    press();
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(input.type).toBe('password');
    press();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(input.type).toBe('password');
  });

  it('hides again when the field is cleared, by typing or by the owner', () => {
    const { input, type, press, fixture } = setup();
    type('hunter2');
    press();
    type('');
    expect(input.type).toBe('password');
    type('again');
    press();
    fixture.componentInstance.value.set('');
    fixture.detectChanges();
    expect(input.type).toBe('password');
  });

  it('hides after revealMs', () => {
    vi.useFakeTimers();
    try {
      const { input, type, press } = setup(1000);
      type('hunter2');
      press();
      vi.advanceTimersByTime(1000);
      expect(input.type).toBe('password');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('masked entry goes through PasswordField', () => {
  it('has no password input outside <app-password-field>, and no hand-rolled type toggle', () => {
    const root = resolve(process.cwd(), 'apps/web/src/app');
    const offenders: string[] = [];
    for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!/\.(html|ts)$/.test(name) || name.endsWith('.spec.ts') || name.includes('password-field')) continue;
      const source = readFileSync(join(root, name), 'utf8');
      const outside = source.replace(/<app-password-field\b[\s\S]*?<\/app-password-field>/g, '');
      if (/type="password"|\[(attr\.)?type\]="[^"]*'password'/.test(outside)) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });
});
