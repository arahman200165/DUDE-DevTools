/**
 * The route of the Android inbox (32-SS5, Milestone 1022, PD-261): a static file `app/savesphere/inbox.tsx` that sorts before `[id].tsx`, entered from the SaveSphere home. It takes no parameters and carries no
 * content; deep links stay navigation-only.
 */
export const INBOX_ROUTE = '/savesphere/inbox';

export const INBOX_ENTRY = { testID: 'inbox-entry', title: 'Inbox', hint: 'Triage what you captured: file, snooze, archive, tag or turn into a task', route: INBOX_ROUTE } as const;
