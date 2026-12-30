import { SaveSphereSharingScreen } from '../../src/screens/savesphere-sharing-screen';
import { SecureScreenGate } from '../../src/ui/secure-screen-gate';

/** Guest addresses and the password step: screenshot-protected like the Share screen (32-SS6, Milestone 1083). */
export default function SaveSphereSharingRoute() {
  return <SecureScreenGate><SaveSphereSharingScreen /></SecureScreenGate>;
}
