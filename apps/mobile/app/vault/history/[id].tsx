import { VaultHistoryScreen } from '../../../src/screens/vault-history-screen';
import { SecureScreenGate } from '../../../src/ui/secure-screen-gate';

/** FLAG_SECURE while focused; no vault content until the window is confirmed secure (32-SS5, Milestone 1042, PD-261). */
export default function VaultHistoryRoute() { return <SecureScreenGate><VaultHistoryScreen /></SecureScreenGate>; }
