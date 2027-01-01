import { SaveSphereAskScreen } from '../../src/screens/savesphere-ask-screen';
import { SecureScreenGate } from '../../src/ui/secure-screen-gate';

/** Answers quote the owner's notes under the owner sign-in: screenshot-protected like the other owner screens (32-SS6, Milestone 1107). */
export default function SaveSphereAskRoute() { return <SecureScreenGate><SaveSphereAskScreen /></SecureScreenGate>; }
