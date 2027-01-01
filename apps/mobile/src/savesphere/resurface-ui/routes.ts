/**
 * The static routes of resurfacing and of "waiting to sync" (32-SS6, Milestone 1108; PD-290): files under `app/savesphere/` that sort before `[id].tsx`, entered from the SaveSphere home. No parameters, no content.
 */
export const RESURFACED_ROUTE = '/savesphere/resurfaced';
export const PENDING_ROUTE = '/savesphere/pending';

export const RESURFACED_ENTRY = { testID: 'resurfaced-entry', title: 'Resurfaced', hint: 'Items worth another look today', route: RESURFACED_ROUTE } as const;
