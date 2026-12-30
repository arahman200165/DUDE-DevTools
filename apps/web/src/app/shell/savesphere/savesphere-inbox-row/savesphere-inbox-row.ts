import { Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereInboxEntry } from '@dude-devtools/contracts/hub';
import { DUPLICATE_BADGE, SNOOZE_CHOICES, toInboxRow, type SnoozeChoice } from '../../../core/savesphere/savesphere-inbox';
import { SaveSphereShareMarks } from '../sharing/savesphere-share-marks';

/**
 * One inbox row (32-SS3, Milestone 899, PD-183, PD-185): a checkbox, the title link, the type, the source channel badge, the "Duplicate of an existing item" badge, why it needs review, when it was
 * captured, and Done, Archive and Trash. Stateless: the page owns the store calls and the roving focus. The row itself is the keyboard target (j and k move, Enter opens, x selects, e marks done;
 * the page handles the keys that move between rows and this row reports the rest through its outputs). Every cue is text, never color alone. Keys: j and k or the arrows move, Enter opens, x selects, e done, a archive, # or Delete trash; on the desktop's own inbox (`local`) also s snooze until tomorrow morning, t convert to task, f file and l tag (these two open the bulk bar's control for this row).
 */
@Component({
  selector: 'app-savesphere-inbox-row',
  imports: [SaveSphereShareMarks, RouterLink],
  templateUrl: './savesphere-inbox-row.html',
  host: { class: 'block' },
})
export class SaveSphereInboxRow {
  readonly entry = input.required<SaveSphereInboxEntry>();
  readonly selected = input(false);
  /** The row that owns the roving tab stop. */
  readonly active = input(false);
  readonly busy = input(false);
  /** The desktop's own inbox (Milestone 1022): the row also offers "To task" and a snooze choice, and its keys also snooze, convert, file and tag. */
  readonly local = input(false);
  /** The row's AI suggestions are open below it (Milestone 1032, Hub web only). */
  readonly suggestionsOpen = input(false);

  readonly toggle = output<void>();
  readonly done = output<void>();
  readonly archive = output<void>();
  readonly trash = output<void>();
  /** Desktop inbox only: turn the item into a task; snooze it until a choice; open the bulk bar's File or Tag control for this row. */
  readonly convert = output<void>();
  readonly snooze = output<SnoozeChoice['id']>();
  readonly focusBar = output<'file' | 'tag'>();
  /** Show or hide the row's AI suggestions (the "Suggestions" badge; Hub web only, only when the Hub has some for the item). */
  readonly toggleSuggestions = output<void>();
  /** A key the page handles because it moves between rows or opens one: `next`, `previous`, `open`. */
  readonly navigate = output<'next' | 'previous' | 'open'>();

  protected readonly row = computed(() => toInboxRow(this.entry(), Date.now()));
  /** How many suggested fields the Hub holds for the item; 0 (and no badge) on the desktop's own inbox, where proposals do not exist. */
  protected readonly suggestionCount = computed(() => (this.local() ? 0 : (this.entry().suggestionCount ?? 0)));
  protected readonly duplicateBadge = DUPLICATE_BADGE;
  protected readonly snoozeChoices = SNOOZE_CHOICES;

  protected onKeydown(event: KeyboardEvent): void {
    // Only when the row itself has focus: a key typed in a button or the link keeps its own meaning.
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case 'j':
      case 'ArrowDown':
        event.preventDefault();
        this.navigate.emit('next');
        break;
      case 'k':
      case 'ArrowUp':
        event.preventDefault();
        this.navigate.emit('previous');
        break;
      case 'Enter':
        event.preventDefault();
        this.navigate.emit('open');
        break;
      case 'x':
        event.preventDefault();
        this.toggle.emit();
        break;
      case 'e':
        event.preventDefault();
        if (!this.busy()) this.done.emit();
        break;
      case 'a':
        event.preventDefault();
        if (!this.busy()) this.archive.emit();
        break;
      case '#':
      case 'Delete':
        event.preventDefault();
        if (!this.busy()) this.trash.emit();
        break;
      case 's':
        // Desktop inbox: snooze until tomorrow morning; the select on the row has the other choices.
        if (!this.local()) return;
        event.preventDefault();
        if (!this.busy()) this.snooze.emit('tomorrow');
        break;
      case 't':
        if (!this.local()) return;
        event.preventDefault();
        if (!this.busy()) this.convert.emit();
        break;
      case 'f':
      case 'l':
        if (!this.local()) return;
        event.preventDefault();
        this.focusBar.emit(event.key === 'f' ? 'file' : 'tag');
        break;
    }
  }

  protected onSnoozeChoice(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const choice = select.value as SnoozeChoice['id'] | '';
    select.value = '';
    if (choice !== '') this.snooze.emit(choice);
  }
}
