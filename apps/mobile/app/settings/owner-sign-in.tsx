import { OwnerSignInScreen } from '../../src/screens/owner-sign-in-screen';
import { SecureScreenGate } from '../../src/ui/secure-screen-gate';

/** FLAG_SECURE while focused: the Hub password is typed here (32-SS6, PD-283). Reached from Settings only, never from a link. */
export default function OwnerSignInRoute() { return <SecureScreenGate><OwnerSignInScreen /></SecureScreenGate>; }
