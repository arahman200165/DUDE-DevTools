import { VaultScreen } from '../../src/screens/vault-screen';
import { SecureScreenGate } from '../../src/ui/secure-screen-gate';

/** FLAG_SECURE while focused; no vault content until the window is confirmed secure (32-SS5, Milestone 1042, PD-261). */
export default function VaultRoute() { return <SecureScreenGate><VaultScreen /></SecureScreenGate>; }
