/**
 * The route of the Android Ask screen (32-SS5, Milestone 1042, PD-258): a static file `app/savesphere/ask.tsx` that sorts before `[id].tsx`, entered from the SaveSphere home and from an item. It takes at most one
 * parameter, `item`, an item ID (never text, a title or a question); anything that is not a UUID is ignored. Deep links stay navigation-only.
 */
export const ASK_ROUTE = '/savesphere/ask';

export const ASK_ENTRY = { testID: 'ask-entry', title: 'Ask', hint: 'Ask questions about your notes (the Copilot runs on your Hub)', route: ASK_ROUTE } as const;

export const askRoute = (itemId: string): string => `${ASK_ROUTE}?item=${itemId}`;
