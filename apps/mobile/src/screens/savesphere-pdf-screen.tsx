import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRouter } from 'expo-router';
import { PDF_HOST_SENTENCES } from '../savesphere/pdf-host/errors';
import { pdfNative } from '../savesphere/pdf-host/native';
import { resolvePdfSource, type PdfSource } from '../savesphere/pdf-host/source';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Screen, Section } from '../ui/primitives';
import { SaveSpherePdfViewer } from '../ui/savesphere-pdf-viewer';

/**
 * The PDF viewer route of the Android SaveSphere (32-SS4, Milestone 979): reachable from a PDF `file` item and from the PDF attachments of a note (the item screen's "Open in viewer"). It resolves the
 * attachment's private blob file first (fetching it within the budget when it is not on the phone, like "Open"), then mounts the locked-down viewer; every refusal is a calm sentence with a way back.
 */
export function SaveSpherePdfScreen({ itemId, attachmentId, initialPage }: { readonly itemId: string; readonly attachmentId: string; readonly initialPage?: number }) {
  const { theme } = useWorkbench();
  const router = useRouter();
  const { runtime } = useSaveSphere();
  const [result, setResult] = useState<{ readonly source: PdfSource } | { readonly message: string } | null>(null);
  const back = useCallback(() => { if (router.canGoBack()) router.back(); else router.replace(`/savesphere/${itemId}`); }, [router, itemId]);

  useEffect(() => {
    let active = true;
    setResult(null);
    const native = pdfNative();
    if (runtime === null || itemId === '' || attachmentId === '') { setResult({ message: PDF_HOST_SENTENCES['not-on-device'] }); return undefined; }
    if (native === null) { setResult({ message: PDF_HOST_SENTENCES['no-native'] }); return undefined; }
    void resolvePdfSource({ replica: runtime.replica, engine: () => runtime.engine(), files: runtime.files, native }, itemId, attachmentId)
      .then(value => { if (active) setResult(value.ok ? { source: value.source } : { message: value.message }); });
    return () => { active = false; };
  }, [runtime, itemId, attachmentId]);

  const hub = useMemo(() => () => runtime?.annotationHub() ?? null, [runtime]);
  if (result === null) return <Screen><View accessibilityLabel="Opening the PDF" style={{ padding: theme.metrics.spacePanel }}><ActivityIndicator color={theme.colors.accent} /></View></Screen>;
  if ('message' in result || runtime === null) {
    return <Screen><Section title="PDF"><Label accessibilityRole="alert">{'message' in result ? result.message : PDF_HOST_SENTENCES['not-on-device']}</Label><Button title="Back" onPress={back} /></Section></Screen>;
  }
  return <SaveSpherePdfViewer key={result.source.docId} source={result.source} replica={runtime.replica} hub={hub} onBack={back} initialPage={initialPage} />;
}
