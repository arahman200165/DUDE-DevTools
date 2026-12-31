import { resolveAsk, type AskConnection, type AskPlan } from '../ask-ui/ask-model';

/**
 * Export and import on Android (32-SS6, Milestone 1087, PD-286). Both routes take the owner web or desktop session only: this phone's device, vault and 15-minute owner tokens are all refused, the last by the
 * closed route allowlist of PD-283. So the phone calls nothing and holds no package; for a Hub with a public certificate it opens the Hub's own SaveSphere settings in the browser, where the owner signs in.
 */
export const TRANSFER_TITLE = 'Export and import';
export const TRANSFER_TEXT = 'Exporting and importing your library is not available in this app: the sign-in this phone holds cannot do it. Use SaveSphere settings in your Hub\'s web interface or in the desktop app.';
export const TRANSFER_OPEN_LABEL = 'Open SaveSphere settings in your Hub';
export const TRANSFER_PINNED_NOTE = 'A browser on this phone cannot verify the pinned certificate it uses, so open your Hub from a computer.';
export const TRANSFER_OFFLINE_NOTE = 'Connect this phone to your Hub (Settings, Connection) to get a link to it here.';

export interface TransferView { readonly note: string; readonly plan: AskPlan; readonly url: string | null }

export function transferView(connection: AskConnection): TransferView {
  const plan = resolveAsk(connection, null);
  if (plan.kind === 'browser') return { note: `Opens ${plan.domain} in your browser. You sign in there with your Hub password, and the browser saves or picks the file.`, plan, url: plan.settingsUrl };
  return { note: plan.kind === 'pinned' ? TRANSFER_PINNED_NOTE : TRANSFER_OFFLINE_NOTE, plan, url: null };
}
