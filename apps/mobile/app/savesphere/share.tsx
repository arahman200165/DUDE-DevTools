import { useLocalSearchParams } from 'expo-router';
import { SaveSphereShareScreen } from '../../src/screens/savesphere-share-screen';
import { shareParams } from '../../src/savesphere/sharing-ui/share-model';
import { Label, Screen } from '../../src/ui/primitives';
import { SecureScreenGate } from '../../src/ui/secure-screen-gate';

/** The Share screen shows one-time links, so it is screenshot-protected (32-SS6, Milestone 1083). */
export default function SaveSphereShareRoute() {
  const { kind, id } = useLocalSearchParams<{ kind: string; id: string }>();
  const params = shareParams(kind, id);
  if (params === null) return <Screen><Label muted>There is nothing to share here.</Label></Screen>;
  return <SecureScreenGate><SaveSphereShareScreen key={`${params.kind}:${params.id}`} kind={params.kind} id={params.id} /></SecureScreenGate>;
}
