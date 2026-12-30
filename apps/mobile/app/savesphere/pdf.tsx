import { useLocalSearchParams } from 'expo-router';
import { SaveSpherePdfScreen } from '../../src/screens/savesphere-pdf-screen';

export default function SaveSpherePdfRoute() {
  const { item, attachment, page } = useLocalSearchParams<{ item: string; attachment: string; page?: string }>();
  // `page` (0-based) is a comment's jump (Milestone 1083); anything but a small whole number is ignored.
  return <SaveSpherePdfScreen itemId={typeof item === 'string' ? item : ''} attachmentId={typeof attachment === 'string' ? attachment : ''} initialPage={typeof page === 'string' && /^\d{1,4}$/.test(page) ? Number(page) : undefined} />;
}
