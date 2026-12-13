import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRouter } from 'expo-router';
import { fallbackNote } from '../savesphere/editor-host/access';
import type { ImageSourceDeps } from '../savesphere/editor-host/image-source';
import { itemRoute } from '../savesphere/item-route';
import { itemTitle } from '../savesphere/item-model';
import type { ReplicaItem } from '../savesphere/types';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Screen, Section } from '../ui/primitives';
import { SaveSphereCanvasView } from '../ui/savesphere-canvas-view';

export const CANVAS_UNAVAILABLE_NOTICE = 'The canvas could not be opened here.';

/**
 * The canvas route of the Android SaveSphere (32-SS4, Milestone 994 part B): `/savesphere/canvas?item=<id>[&element=<id>]`, reached from a canvas row (list or search; a hit names the element to centre on), the item
 * screen's "Open the canvas" and a canvas card. It resolves the item from the replica first, so an item that is not on this device, is not a canvas, or cannot be opened says so in a calm sentence with a way back,
 * then mounts the locked-down canvas page.
 */
export function SaveSphereCanvasScreen({ itemId, elementId }: { readonly itemId: string; readonly elementId?: string }) {
  const { theme } = useWorkbench();
  const router = useRouter();
  const { runtime, revision } = useSaveSphere();
  const [item, setItem] = useState<ReplicaItem | null | undefined>(undefined);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const back = useCallback(() => { if (router.canGoBack()) router.back(); else router.replace('/savesphere'); }, [router]);
  useEffect(() => { setUnavailable(null); }, [itemId]);

  useEffect(() => {
    if (runtime === null || itemId === '') { setItem(null); return undefined; }
    let active = true;
    // only the identity of the item is read here: the canvas itself is read by the controller, and a later change must not remount the page
    void runtime.replica.getItem(itemId).then(value => { if (active) setItem(current => current !== undefined && current !== null && value !== null && current.id === value.id && current.type === value.type ? current : value); }).catch(() => { if (active) setItem(null); });
    return () => { active = false; };
  }, [runtime, itemId, revision]);

  /** A card, or any link, opens the item it names: a canvas on the canvas screen, anything else on the item screen. */
  const openItem = useCallback((id: string) => {
    if (runtime === null) return;
    void runtime.replica.getItem(id).then(target => { router.push(itemRoute(target?.type, id)); }, () => { router.push(itemRoute(undefined, id)); });
  }, [runtime, router]);

  const images = useMemo<ImageSourceDeps | undefined>(() => runtime === null ? undefined : {
    replica: runtime.replica, files: runtime.files,
    fetchAttachment: () => { const engine = runtime.engine(); return engine === null ? null : (attachmentId: string) => engine.fetchAttachment(attachmentId); },
  }, [runtime]);

  if (item === undefined) return <Screen><View accessibilityLabel="Opening the canvas" style={{ padding: theme.metrics.spacePanel }}><ActivityIndicator color={theme.colors.accent} /></View></Screen>;
  if (item === null || item.type !== 'canvas' || runtime === null) {
    return <Screen><Section title="Canvas"><Label accessibilityRole="alert">{item !== null && item.type !== 'canvas' ? 'This item is not a canvas.' : 'This canvas is not on this device. It may have been removed, or it has not synced yet.'}</Label><Button title="Back" onPress={back} /></Section></Screen>;
  }
  if (unavailable !== null) {
    return <Screen><Section title={itemTitle(item)}><Label accessibilityRole="alert" accessibilityLiveRegion="polite">{fallbackNote(unavailable, CANVAS_UNAVAILABLE_NOTICE, 'canvas')}</Label><Button title="Back" onPress={back} /></Section></Screen>;
  }
  return <SaveSphereCanvasView key={item.id} itemId={item.id} {...(elementId === undefined ? {} : { focusElementId: elementId })} replica={runtime.replica} openItem={openItem} {...(images === undefined ? {} : { images })} onUnavailable={setUnavailable} />;
}
