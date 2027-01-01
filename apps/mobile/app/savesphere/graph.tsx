import { SaveSphereGraphScreen } from '../../src/screens/savesphere-graph-screen';
import { SecureScreenGate } from '../../src/ui/secure-screen-gate';

/** The graph shows the whole library's titles and links at once, so it is screenshot-protected. */
export default function SaveSphereGraphRoute() { return <SecureScreenGate><SaveSphereGraphScreen /></SecureScreenGate>; }
