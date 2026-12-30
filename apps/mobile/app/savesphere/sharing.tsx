import { useLocalSearchParams } from 'expo-router';
import { SaveSphereSharingScreen } from '../../src/screens/savesphere-sharing-screen';
import { treatParam } from '../../src/savesphere/sharing-ui/share-model';
import { SecureScreenGate } from '../../src/ui/secure-screen-gate';

/** Guest addresses and the password step: screenshot-protected like the Share screen (32-SS6, Milestone 1083). */
export default function SaveSphereSharingRoute() {
  const { treat } = useLocalSearchParams<{ treat?: string }>();
  return <SecureScreenGate><SaveSphereSharingScreen treatItemId={treatParam(treat)} /></SecureScreenGate>;
}
