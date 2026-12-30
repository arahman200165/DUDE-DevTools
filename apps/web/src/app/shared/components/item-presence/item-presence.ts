import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { SaveSpherePresencePerson } from '@dude-devtools/contracts/hub/savesphere-presence.schema';

/**
 * Who else has this item open (32-SS6, Milestone 1072, PD-275), for the owner app and the guest app alike: names the Hub set, never cursors. The status element stays in the page while it is empty, so a
 * screen reader hears somebody arrive.
 */
@Component({
  selector: 'app-item-presence',
  template: `<p role="status" class="text-xs text-text-muted" data-testid="item-presence">@if (text(); as here) {Also here: {{ here }}}</p>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ItemPresenceIndicator {
  readonly people = input.required<readonly SaveSpherePresencePerson[]>();
  protected readonly text = computed(() => this.people().map((person) => `${person.name} (${person.kind})`).join(', '));
}
