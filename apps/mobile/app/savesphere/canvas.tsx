import { useLocalSearchParams } from 'expo-router';
import { SaveSphereCanvasScreen } from '../../src/screens/savesphere-canvas-screen';
import { elementParam, itemParam } from '../../src/savesphere/item-route';

export default function SaveSphereCanvasRoute() {
  const { item, element } = useLocalSearchParams<{ item?: string; element?: string }>();
  const elementId = elementParam(element);
  return <SaveSphereCanvasScreen itemId={itemParam(item)} {...(elementId === undefined ? {} : { elementId })} />;
}
