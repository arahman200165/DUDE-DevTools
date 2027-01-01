import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { isNoteLikeItemType } from '@dude-devtools/savesphere/item';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { shareFile } from '../kit/file-io';
import { openAttachment } from '../savesphere/attachment-open';
import { askRoute } from '../savesphere/ask-ui/routes';
import { canAskAboutItem } from '../savesphere/ask-ui/ask-model';
import { canvasRoute, elementParam, itemRoute } from '../savesphere/item-route';
import { pdfNative } from '../savesphere/pdf-host/native';
import { isViewablePdf } from '../savesphere/pdf-host/source';
import { fallbackNote } from '../savesphere/editor-host/access';
import { EDITOR_UNAVAILABLE_NOTICE } from '../savesphere/editor-host/controller';
import {
  MARK_REVIEWED_NEEDS_HUB, itemFlags, itemTitle, reviewReason, saveChip, toAttachmentRow, toBacklinks, toBody, visibleAttachments, TYPE_LABELS,
  type AttachmentRowModel, type BacklinkModel, type BodyModel,
} from '../savesphere/item-model';
import type { ImageSourceDeps } from '../savesphere/editor-host/image-source';
import { attachToNote, type NoteAttachKind } from '../savesphere/note-attach/model';
import { createNoteAttachDeps } from '../savesphere/note-attach/port';
import { resumeScanPages } from '../savesphere/scanner/wiring';
import type { AttachmentRow } from '../savesphere/query';
import type { ReplicaItem } from '../savesphere/types';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { ActionButton, Button, Label, Screen, Section } from '../ui/primitives';
import { SaveSphereEditorWebView } from '../ui/savesphere-editor-webview';
import { SaveStateChip, toneColor } from '../ui/savesphere-parts';
import { SaveSphereItemPins } from '../ui/savesphere-item-pins';
import { SaveSphereItemSharing } from '../ui/savesphere-item-sharing';

/** The properties and reminders panel (Milestone 1021) is its own lazy module: nothing of it is in the startup path or this screen's first render. */
const StructurePanel = lazy(() => import('../ui/savesphere-structure-panel').then(module => ({ default: module.SaveSphereStructurePanel })));
/** Comments (Milestone 1083): lazy for the same reason. */
const CommentsPanel = lazy(() => import('../ui/savesphere-comments-panel').then(module => ({ default: module.SaveSphereCommentsPanel })));

interface Loaded {
  readonly item: ReplicaItem;
  readonly notebooks: readonly string[];
  readonly body: BodyModel;
  readonly attachments: readonly AttachmentRow[];
  readonly backlinks: readonly BacklinkModel[];
  readonly chip: ReturnType<typeof saveChip>;
}

/**
 * One item: title, tags, notebooks, the PD-164 save-state chip, the Needs review reason, the note in the editor WebView (Milestone 881; read-only for a trashed note), attachments
 * with their availability (view and download only on Android), and backlinks. The derived passages as plain paragraphs are the fallback (PD-155): a file, a note whose text has
 * not reached this device, and any note whose editor cannot load or open it, with the reason said above them. Native code never runs Yjs.
 */
export function SaveSphereItemScreen() {
  const { id, block } = useLocalSearchParams<{ id: string; block?: string }>();
  const { theme, actions } = useWorkbench();
  const router = useRouter();
  const { runtime, snapshot, revision } = useSaveSphere();
  const [loaded, setLoaded] = useState<Loaded | null | undefined>(undefined);
  const [showRemoved, setShowRemoved] = useState(false);
  /** Why the editor is not used for this note (`ReadOnlyReason` or a failure word); null while it is. */
  const [editorFallback, setEditorFallback] = useState<string | null>(null);
  useEffect(() => { setEditorFallback(null); }, [id]);

  useEffect(() => {
    if (runtime === null || !id) return undefined;
    let active = true;
    void (async () => {
      const replica = runtime.replica;
      const item = await replica.getItem(id);
      if (item === null) { if (active) setLoaded(null); return; }
      const [collections, passages, stale, attachments, backlinks, saves] = await Promise.all([
        replica.listCollections({ includeTrashed: true }), replica.listPassages(id), replica.staleDerivedDocs(), replica.listAttachments(id), replica.backlinks(id), replica.itemSaveStates([id]),
      ]);
      if (!active) return;
      const names = new Map(collections.map(c => [c.id, c.name]));
      setLoaded({
        item, notebooks: item.collectionIds.map(cid => names.get(cid)).filter((n): n is string => n !== undefined), body: toBody(item, passages, stale.includes(id)),
        attachments, backlinks: toBacklinks(backlinks), chip: saveChip(saves[0]),
      });
    })().catch(() => { if (active) setLoaded(null); });
    return () => { active = false; };
  }, [runtime, id, revision]);

  const attachmentDeps = useCallback(() => runtime === null ? null : ({ replica: runtime.replica, engine: () => runtime.engine(), files: runtime.files, share: shareFile }), [runtime]);

  const open = useCallback(async (model: AttachmentRowModel) => {
    const deps = attachmentDeps();
    if (deps === null) return { ok: false as const, reason: 'SaveSphere is not available.' };
    const result = await openAttachment(deps, model.id);
    return result.ok ? { ok: true as const, value: undefined } : { ok: false as const, reason: result.reason };
  }, [attachmentDeps]);

  /** The editor's `request-attachment`: only this note's own attachments, through the same fetch and share path as the list below. */
  const openFromEditor = useCallback(async (attachmentId: string) => {
    const deps = attachmentDeps();
    if (deps === null || !id) return { ok: false as const, reason: 'SaveSphere is not available.' };
    const result = await openAttachment(deps, attachmentId, { itemId: id });
    return result.ok ? { ok: true as const, url: result.uri } : { ok: false as const, reason: result.reason };
  }, [attachmentDeps, id]);

  /** The bytes of this note's `image` nodes: its own attachments only, from the blob files, fetching through the sync engine when a picture is not on the phone yet. */
  const images = useMemo<ImageSourceDeps | undefined>(() => runtime === null ? undefined : {
    replica: runtime.replica, files: runtime.files,
    fetchAttachment: () => { const engine = runtime.engine(); return engine === null ? null : (attachmentId: string) => engine.fetchAttachment(attachmentId); },
  }, [runtime]);
  const attachDeps = useMemo(() => runtime === null ? null : createNoteAttachDeps(runtime), [runtime]);
  /** "Add image" and "Add file": one picked file becomes an attachment of THIS note, and a sync brings the new row (and the picture's bytes) back. */
  const onAttach = useCallback(async (kind: NoteAttachKind) => {
    if (attachDeps === null || !id) return { ok: false as const, cancelled: false, message: 'SaveSphere is not available.' };
    const outcome = await attachToNote(attachDeps, id, kind);
    if (outcome.ok) void actions.syncNow().catch(() => undefined);
    return outcome;
  }, [attachDeps, id, actions]);

  // Scanned pages that waited for the Hub (Milestone 981): finish their uploads when a note opens and whenever the phone becomes connected, then sync so the attachment rows come back.
  const connected = snapshot?.connected === true;
  useEffect(() => {
    if (runtime === null || !connected) return;
    void resumeScanPages(runtime).then(uploaded => { if (uploaded > 0) void actions.syncNow().catch(() => undefined); });
  }, [runtime, connected, id, actions]);

  const openLinked = useCallback((itemId: string) => { router.push(itemRoute(undefined, itemId)); }, [router]);

  if (loaded === undefined) return <Screen><Label muted accessibilityLiveRegion="polite">Loading…</Label></Screen>;
  if (loaded === null) return <Screen><Section title="Not on this device"><Label>This item is not on this device. It may have been removed, or it has not synced yet.</Label><Button title="Back to SaveSphere" onPress={() => router.back()} /></Section></Screen>;
  const { item, body } = loaded;
  const flags = itemFlags(item);
  const offline = snapshot === null || !snapshot.connected || (snapshot.last?.outcome === 'failed' && snapshot.last.error?.kind === 'unavailable');
  const freeBytes = snapshot === null ? null : Math.max(0, snapshot.usage.budgetBytes - snapshot.usage.usedBytes);
  const context = { offline, freeBytes };
  const attachments = visibleAttachments(loaded.attachments, showRemoved).map(a => toAttachmentRow(a, context));
  // A PDF (a `file` item's original or a note's attachment) can be read and annotated in the viewer, where this build has the native module.
  const viewable = new Set(pdfNative() === null ? [] : loaded.attachments.filter(isViewablePdf).map(a => a.id));
  const removed = loaded.attachments.length - visibleAttachments(loaded.attachments, false).length;
  const reason = item.needsReview ? reviewReason(item) : null;
  return <Screen>
    <View style={{ gap: theme.metrics.spaceNormal }}>
      <Label accessibilityRole="header" style={{ fontSize: theme.metrics.textUi + theme.metrics.spaceNormal, fontWeight: '700' }}>{itemTitle(item)}</Label>
      <Label muted>{[TYPE_LABELS[item.type], ...flags].join(' · ')}</Label>
      <SaveStateChip chip={loaded.chip} />
      {item.tags.length > 0 && <Label accessibilityLabel={`Tags: ${item.tags.join(', ')}`}>{item.tags.map(tag => `#${tag}`).join('  ')}</Label>}
      {loaded.notebooks.length > 0 && <Label accessibilityLabel={`Notebooks: ${loaded.notebooks.join(', ')}`}>Notebooks: {loaded.notebooks.join(', ')}</Label>}
      <SaveSphereItemSharing item={item} />
    </View>
    <SaveSphereItemPins item={item} />
    {reason !== null && <Section title="Needs review">
      <Label style={{ color: toneColor(theme, 'warn') }}>{reason.text}</Label>
      <Label muted>{reason.hint}</Label>
      {reason.link !== null && <Button title={reason.link.label} onPress={() => router.push(`/savesphere/${reason.link!.itemId}`)} />}
      <Label muted>{MARK_REVIEWED_NEEDS_HUB}</Label>
    </Section>}
    {isNoteLikeItemType(item.type) && runtime !== null && editorFallback === null && <Section title="Text">
      <SaveSphereEditorWebView key={item.id} itemId={item.id} focusBlockId={typeof block === 'string' && block !== '' ? block : undefined} replica={runtime.replica} openItem={openLinked} openAttachment={openFromEditor} images={images} onAttach={onAttach} onUnavailable={setEditorFallback} />
    </Section>}
    {item.type === 'canvas' && <Section title="Canvas">
      <Label muted>The canvas opens full screen. It works offline and syncs with your other devices.</Label>
      <Button title="Open the canvas" hint="Draw, write and arrange items on the canvas" onPress={() => router.push(canvasRoute(item.id, elementParam(block)))} />
      {body.blocks.length > 0 && <Label accessibilityRole="header" style={{ fontWeight: '700' }}>Text on this canvas</Label>}
      {body.caution !== null && <Label muted accessibilityLiveRegion="polite">{body.caution}</Label>}
      {body.blocks.map(entry => <Label key={entry.blockId + entry.text} selectable>{entry.text}</Label>)}
    </Section>}
    {isNoteLikeItemType(item.type) && (runtime === null || editorFallback !== null) && <Section title="Text">
      <Label muted accessibilityLiveRegion="polite">{fallbackNote(editorFallback, EDITOR_UNAVAILABLE_NOTICE)}</Label>
      {body.caution !== null && <Label muted accessibilityLiveRegion="polite">{body.caution}</Label>}
      {body.blocks.map(block => <Label key={block.blockId} accessibilityRole={block.kind === 'heading' ? 'header' : undefined} selectable style={block.kind === 'heading' ? { fontWeight: '700', fontSize: theme.metrics.textUi + theme.metrics.spaceMicro } : undefined}>{block.text}</Label>)}
    </Section>}
    {loaded.attachments.length > 0 && <Section title="Attachments">
      {attachments.map(model => <View key={model.id} style={{ gap: theme.metrics.spaceMicro }} accessible={false}>
        <Label style={{ fontWeight: '600' }}>{model.name}{model.trashed ? ' (removed)' : ''}</Label>
        <Label muted>{[model.roleLabel, model.mediaType, model.sizeLabel, model.availability.label].join(' · ')}</Label>
        {model.availability.note !== null && <Label muted>{model.availability.note}</Label>}
        <ActionButton title={model.actionLabel} disabled={!model.availability.canOpen} onPress={() => open(model)} />
        {viewable.has(model.id) && <Button title="Open in viewer" disabled={!model.availability.canOpen} hint="Read and annotate this PDF here" onPress={() => router.push({ pathname: '/savesphere/pdf', params: { item: item.id, attachment: model.id } })} />}
      </View>)}
      {removed > 0 && <Button title={showRemoved ? 'Hide removed attachments' : `Show ${removed} removed`} onPress={() => setShowRemoved(value => !value)} />}
    </Section>}
    {runtime !== null && <Suspense fallback={<Label muted accessibilityLiveRegion="polite">Loading properties…</Label>}><StructurePanel itemId={item.id} /></Suspense>}
    {runtime !== null && <Suspense fallback={<Label muted accessibilityLiveRegion="polite">Loading comments…</Label>}><CommentsPanel key={item.id} itemId={item.id} itemType={item.type} passages={body.blocks} viewablePdfs={viewable} onOpenBlock={blockId => router.setParams({ block: blockId })} /></Suspense>}
    {canAskAboutItem(item) && <Button testID="ask-item-entry" title="Ask, summarize, related (your Hub)" hint="The Copilot runs on your Hub" onPress={() => router.push(askRoute(item.id))} />}
    {loaded.backlinks.length > 0 && <Section title="Linked from">
      {loaded.backlinks.map(link => <Button key={link.itemId} title={link.note === null ? link.title : `${link.title} (${link.note})`} accessibilityLabel={link.accessibilityLabel} hint="Open item" onPress={() => router.push(`/savesphere/${link.itemId}`)} />)}
    </Section>}
  </Screen>;
}
