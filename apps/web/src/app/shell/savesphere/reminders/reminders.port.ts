import type {
  SaveSphereReminder, SaveSphereReminderSettings, SaveSphereReminderSettingsUpdate, SaveSphereRemindersRescheduleRequest, SaveSphereRemindersRescheduleResponse, SaveSphereReminderUpdateRequest,
} from '@dude-devtools/contracts/hub';

/**
 * The reminders port (32-SS5, Milestone 1016; PD-248): list, create a custom reminder, snooze, dismiss and delete, reschedule after a time-zone change, and the reminder settings, over the typed
 * `saveSphereListReminders` family of api-client methods with the credential taken out (the owner cookie plus CSRF on Hub web). A sibling of `SAVESPHERE_TASKS_PORT`, kept under `/savesphere`'s lazy
 * `reminders/` folder so nothing here reaches the eager bundle (PD-262). Hub web answers live and a desktop answers from its replica (`desktop-reminders.adapter.ts`); every other host rejects with a `SaveSphereError` of kind `unavailable`.
 * Every method rejects with a `SaveSphereError`. No title or content is ever sent.
 */
export interface SaveSphereRemindersPort {
  readonly kind: 'hub-web' | 'desktop' | 'unavailable';
  readonly available: boolean;
  /** The reminders of one item, soonest first. */
  forItem(itemId: string): Promise<readonly SaveSphereReminder[]>;
  /** Every reminder up to `to` (an instant), soonest first, at most one page of 200. */
  upTo(to: string): Promise<readonly SaveSphereReminder[]>;
  create(itemId: string, at: string): Promise<SaveSphereReminder>;
  update(id: string, body: SaveSphereReminderUpdateRequest): Promise<SaveSphereReminder>;
  remove(id: string): Promise<void>;
  reschedule(body: SaveSphereRemindersRescheduleRequest): Promise<SaveSphereRemindersRescheduleResponse>;
  settings(): Promise<SaveSphereReminderSettings>;
  updateSettings(body: SaveSphereReminderSettingsUpdate): Promise<SaveSphereReminderSettings>;
  /** The titles of items by id, best effort: an item that cannot be read is simply absent. */
  titles(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export const REMINDERS_NEED_HUB = 'Reminders need the Hub: open DUDE-DevTools from your Hub in a browser.';
