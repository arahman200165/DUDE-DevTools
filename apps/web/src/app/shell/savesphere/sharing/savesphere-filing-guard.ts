import { ApplicationRef, EnvironmentInjector, Injectable, createComponent, inject } from '@angular/core';
import { findNode } from '../../../core/savesphere/savesphere-collections';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { filingExposure, type FilingExposure, type FilingRequest } from './filing-warning-model';
import { SaveSphereFilingDialog } from './savesphere-filing-dialog';
import { SAVESPHERE_SHARE_MARKS } from './share-marks.source';

export const UNCHECKED = 'Your Hub could not be asked whether this is shared. If it is, others will see it.';

/**
 * Asks before the owner puts something where others can see it (32-SS6, Milestone 1078; PD-271). Hub web reads the Hub each time, so the answer is never a stale one; a desktop reads this device's copy
 * (Milestone 1081), which works offline. Where sharing cannot be managed it asks nothing. A paused or switched-off share still asks: the thing is visible as soon as sharing is on again. Background filing (AI auto-apply, mail and import rules) is not asked about.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereFilingGuard {
  private readonly source = inject(SAVESPHERE_SHARE_MARKS);
  private readonly appRef = inject(ApplicationRef);
  private readonly injector = inject(EnvironmentInjector);

  /** True when the change may go ahead. */
  async confirm(request: FilingRequest): Promise<boolean> {
    if (this.source === null || request.notebookIds.length === 0) return true;
    let exposed: FilingExposure[];
    try {
      exposed = filingExposure(await this.source.overview(), request);
    } catch {
      return this.ask([UNCHECKED]);
    }
    if (exposed.length === 0) return true;
    const tree = this.injector.get(SaveSphereStore).collectionTree();
    return this.ask(exposed.map((entry) => {
      const name = findNode(tree, entry.notebookId)?.name;
      const who = [entry.people ? 'the people it is shared with' : '', entry.link ? 'anyone with its public link' : ''].filter((part) => part !== '').join(' and ');
      return `${name === undefined ? 'This notebook' : `“${name}”`} is shared: ${request.what} will be visible to ${who}.`;
    }));
  }

  private ask(lines: readonly string[]): Promise<boolean> {
    return new Promise((resolve) => {
      const opener = document.activeElement as HTMLElement | null;
      const host = document.body.appendChild(document.createElement('div'));
      const ref = createComponent(SaveSphereFilingDialog, { environmentInjector: this.injector, hostElement: host });
      ref.setInput('lines', lines);
      const subscription = ref.instance.answered.subscribe((answer) => {
        subscription.unsubscribe();
        this.appRef.detachView(ref.hostView);
        ref.destroy();
        host.remove();
        opener?.focus();
        resolve(answer);
      });
      this.appRef.attachView(ref.hostView);
    });
  }
}
