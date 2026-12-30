import { ApplicationRef, EnvironmentInjector, createComponent, inject } from '@angular/core';
import { HubStepUpDialog } from '../../../shared/components/hub-step-up-dialog/hub-step-up-dialog';

/**
 * The owner password prompt on a desktop, where no overlay draws `HubStepUpService`: the same dialog, mounted for one question. Call it in an injection context; the answer is null when cancelled.
 */
export function injectDesktopStepUp(): (message?: string) => Promise<string | null> {
  const appRef = inject(ApplicationRef);
  const injector = inject(EnvironmentInjector);
  return (message) => new Promise((resolve) => {
    const opener = document.activeElement as HTMLElement | null;
    const host = document.body.appendChild(document.createElement('div'));
    const ref = createComponent(HubStepUpDialog, { environmentInjector: injector, hostElement: host });
    ref.setInput('message', message ?? null);
    const done = (password: string | null): void => {
      appRef.detachView(ref.hostView);
      ref.destroy();
      host.remove();
      opener?.focus();
      resolve(password);
    };
    ref.instance.submitted.subscribe(done);
    ref.instance.cancelled.subscribe(() => done(null));
    appRef.attachView(ref.hostView);
  });
}
