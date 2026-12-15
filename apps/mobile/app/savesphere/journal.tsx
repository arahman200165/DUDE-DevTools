import { useLocalSearchParams } from 'expo-router';
import { SaveSphereJournalScreen } from '../../src/screens/savesphere-journal-screen';

export default function SaveSphereJournalRoute() {
  const { period, date } = useLocalSearchParams<{ period?: string; date?: string }>();
  return <SaveSphereJournalScreen periodParam={period} dateParam={date} />;
}
