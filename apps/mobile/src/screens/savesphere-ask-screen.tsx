import { useEffect, useMemo, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import type { SaveSphereCopilotClaim, SaveSphereSummaryTarget } from '@dude-devtools/contracts/hub';
import { createAskController, type AskController } from '../savesphere/ask-ui/ask-controller';
import { NEEDS_HUB_BODY, NEEDS_HUB_TITLE, parseAskItemParam } from '../savesphere/ask-ui/ask-model';
import { createCopilotPort, type CopilotPort } from '../savesphere/ask-ui/copilot-port';
import type { Disclosure } from '../savesphere/ask-ui/copilot-words';
import { createPanelsController } from '../savesphere/ask-ui/item-panels-controller';
import { usePhoneOwner } from '../savesphere/owner/use-phone-owner';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label, Screen, Section } from '../ui/primitives';
import { Choice, useBoxStyle, useController } from '../ui/savesphere-sharing-parts';

/**
 * Ask on Android (32-SS6, Milestone 1107, PD-288): questions with saved threads, summaries and related items, over the phone's owner sign-in. The Hub does all of the AI work and keeps the vault out.
 * Everything it answers is untrusted and shown as plain text. Nothing is stored on the phone, its route is wrapped in the screenshot gate, and it opens no dialog window.
 */
export function SaveSphereAskScreen() {
  const { snapshot } = useWorkbench();
  const params = useLocalSearchParams<{ item?: string }>();
  const itemId = parseAskItemParam(params.item);
  const { owner, view } = usePhoneOwner();
  const [started, setStarted] = useState(false);
  useEffect(() => { void owner?.refresh(); }, [owner]);
  const signedIn = view?.state === 'signed-in';
  useEffect(() => { if (signedIn) setStarted(true); }, [signedIn]);
  const port = useMemo(() => (owner === null ? null : createCopilotPort(owner)), [owner]);

  if (snapshot.connection.kind !== 'connected') return <Screen><Section title={NEEDS_HUB_TITLE}><Label testID="ask-status">{NEEDS_HUB_BODY}</Label></Section></Screen>;
  if (owner === null || port === null || view === null || view.state === 'unavailable') return <Screen><Label muted>Ask is not available on this device.</Label></Screen>;
  if (!started) return <Screen><Section title="Ask">
    {view.state === 'stored' ? <>
      <Label>Confirm it is you to ask your notes.</Label>
      <Button testID="ask-unlock" title={view.busy ? 'Signing in…' : 'Unlock with biometrics'} selected disabled={view.busy} onPress={() => { void owner.unlock(); }} />
      {view.message !== null && <Label accessibilityRole="alert">{view.message}</Label>}
    </> : <Label testID="ask-signed-out">You are not signed in as the Hub owner on this phone. Sign in under Settings, Owner sign-in, then come back.</Label>}
  </Section></Screen>;
  return <AskBody key={itemId ?? ''} port={port} itemId={itemId} />;
}

interface Place { readonly id: string; readonly name: string; readonly kind: 'notebook' | 'collection' }

function AskBody({ port, itemId }: { readonly port: CopilotPort; readonly itemId: string | null }) {
  const { runtime } = useSaveSphere();
  const controller = useMemo(() => createAskController(port, itemId === null ? undefined : { onlyItemId: itemId }), [port, itemId]);
  const [place, setPlace] = useState<Place | null>(null);
  const [places, setPlaces] = useState<readonly Place[] | null>(null);
  const onlyItem = useController(controller).scope?.onlyItemId !== undefined;
  const choose = (next: Place | null) => {
    setPlace(next);
    controller.setScope(next === null ? undefined : next.kind === 'notebook' ? { notebookId: next.id } : { collectionId: next.id });
  };
  const list = async () => {
    const rows = (await runtime?.replica.listCollections()) ?? [];
    setPlaces(rows.filter(row => !row.smart).map(row => ({ id: row.id, name: row.name, kind: row.parentId === null ? 'notebook' : 'collection' })));
  };
  return <Screen>
    <Section title="Scope">
      {itemId !== null ? <>
        <Label testID="ask-scope">{onlyItem ? 'Only this item and its links.' : 'All your notes.'}</Label>
        <Button testID="ask-scope-toggle" title={onlyItem ? 'Search everything instead' : 'Only this item'} onPress={() => controller.setScope(onlyItem ? undefined : { onlyItemId: itemId })} />
      </> : <>
        <Label testID="ask-scope">{place === null ? 'All your notes.' : `Only ${place.kind} “${place.name}”.`}</Label>
        {places === null ? <Button testID="ask-scope-pick" title="Limit to a notebook or collection" onPress={() => { void list(); }} />
          : <>
            <Choice radio label="All your notes" checked={place === null} onPress={() => choose(null)} />
            {places.map(entry => <Choice key={entry.id} radio label={`${entry.name} (${entry.kind})`} checked={place?.id === entry.id} onPress={() => choose(entry)} />)}
          </>}
      </>}
    </Section>
    <AskSection controller={controller} />
    {itemId !== null ? <Panels key={itemId} port={port} target={{ kind: 'item', id: itemId }} />
      : place !== null ? <Panels key={place.id} port={port} target={{ kind: place.kind, id: place.id }} /> : null}
    <Threads controller={controller} />
  </Screen>;
}

function Preview({ preview }: { readonly preview: Disclosure }) {
  const box = useBoxStyle();
  return <Section title="Before sending"><Label testID="ask-disclosure">{preview.headline}</Label>
    {preview.items.map((title, i) => <Label key={i} style={box}>{title}</Label>)}
    {preview.lines.map(line => <Label key={line} muted>{line}</Label>)}
    {preview.refusal !== null && <Label accessibilityRole="alert">{preview.refusal}</Label>}
  </Section>;
}

const openItem = (itemId: string): void => { const id = parseAskItemParam(itemId); if (id !== null) router.push(`/savesphere/${id}`); };

function Points({ points }: { readonly points: readonly Pick<SaveSphereCopilotClaim, 'text' | 'citations' | 'unsupported'>[] }) {
  const box = useBoxStyle();
  return <>{points.map((point, i) => <Section key={i} title={point.unsupported ? `Claim ${i + 1}: unsupported, your notes do not back it` : `Claim ${i + 1}`}>
    <Label selectable style={box}>{point.text}</Label>
    {point.citations.map((citation, j) => <Button key={j} title={`${citation.title || 'Untitled'}${citation.guestWritten === true ? ' (written by a guest)' : ''}`} hint="Opens the cited item" onPress={() => openItem(citation.itemId)} />)}
  </Section>)}</>;
}

function AskSection({ controller }: { readonly controller: AskController }) {
  const state = useController(controller);
  const busy = state.working !== 'idle';
  const send = state.preview?.needsExplicitSend === true && state.preview.canSend;
  return <Section title="Ask">
    {state.turns.map(turn => <Section key={turn.id} title={turn.question}>
      <Label muted>{turn.origin}</Label>
      <Label selectable testID="ask-answer">{turn.answer}</Label>
      <Points points={turn.claims} />
      <Label muted>{turn.sent}</Label>
    </Section>)}
    <Field label="Your question" testID="ask-question" multiline value={state.question} onChangeText={controller.setQuestion} editable={!busy} />
    <Choice label="If nothing matches, answer from general knowledge (labelled as not from your notes)" checked={state.general} disabled={busy} onPress={() => controller.setGeneral(!state.general)} />
    {state.preview !== null && <Preview preview={state.preview} />}
    <Button testID="ask-send" title={state.working === 'sending' ? 'Waiting for the answer…' : state.working === 'previewing' ? 'Checking…' : send ? `Send to ${state.preview!.provider}` : 'Ask'}
      selected disabled={busy || state.question.trim() === ''} onPress={() => { void controller.submit(); }} />
    {state.error !== null && <Label accessibilityRole="alert" testID="ask-error">{state.error}</Label>}
    {state.threadId !== null && <Button testID="ask-new-thread" title="New thread" disabled={busy} onPress={controller.newThread} />}
  </Section>;
}

function Panels({ port, target }: { readonly port: CopilotPort; readonly target: SaveSphereSummaryTarget }) {
  const controller = useMemo(() => createPanelsController(port, target), [port, target.kind, target.id]);
  const state = useController(controller);
  const busy = state.working !== 'idle';
  const summary = state.summary;
  const send = state.preview?.needsExplicitSend === true && state.preview.canSend;
  return <>
    <Section title="Summary">
      {summary === undefined && <Button testID="summary-show" title="Show summary" disabled={busy} onPress={() => { void controller.load(); }} />}
      {summary === null && <Label muted>No summary yet.</Label>}
      {summary && <>
        <Label muted>{`AI summary, not your text. Written by ${summary.model || summary.providerId || 'the provider'} on ${summary.createdAt.slice(0, 10)} from ${summary.covered.passages} passages.`}</Label>
        {summary.stale && <Label accessibilityRole="alert">Stale: the source changed.</Label>}
        {summary.source === 'general-knowledge' && <Label>General knowledge, not backed by your notes.</Label>}
        <Label selectable testID="summary-text">{summary.summary}</Label>
        <Points points={summary.points} />
      </>}
      {state.preview !== null && <Preview preview={state.preview} />}
      {summary !== undefined && <Button testID="summary-generate" title={busy ? 'Working…' : send ? `Send to ${state.preview!.provider}` : summary === null ? 'Summarize' : 'Summarize again'} disabled={busy} onPress={() => { void controller.generate(); }} />}
      {send && <Button title="Cancel, send nothing" disabled={busy} onPress={controller.dismiss} />}
      {summary && <>
        {state.confirmingDelete && <><Label>Delete this summary?</Label><Button title="Keep" onPress={controller.keep} /></>}
        <Button testID="summary-delete" title="Delete summary" disabled={busy} onPress={() => { void controller.remove(); }} />
      </>}
      {state.error !== null && <Label accessibilityRole="alert">{state.error}</Label>}
    </Section>
    {target.kind === 'item' && <Section title="Related items">
      {state.related === null ? <Button testID="related-show" title="Show related items" disabled={busy} onPress={() => { void controller.showRelated(); }} />
        : <>
          {state.related.degraded !== null && <Label muted>Similar items need embeddings: showing links only.</Label>}
          {state.related.items.length === 0 && <Label muted>Nothing is related to this item yet.</Label>}
          {state.related.items.map(row => <Button key={row.itemId} hint="Opens the item" onPress={() => openItem(row.itemId)}
            title={`${row.title || 'Untitled'} (${row.reason === 'linked' ? 'linked from this item' : row.reason === 'backlink' ? 'links to this item' : 'similar'})`} />)}
        </>}
    </Section>}
  </>;
}

function Threads({ controller }: { readonly controller: AskController }) {
  const state = useController(controller);
  const busy = state.working !== 'idle';
  return <Section title="Saved threads">
    {state.threads === null ? <Button testID="threads-show" title="Show threads" disabled={busy} onPress={() => { void controller.loadThreads(); }} />
      : <>
        {state.threads.length === 0 && <Label muted>No saved threads.</Label>}
        {state.threads.map(thread => <Section key={thread.id} title={thread.title || 'Untitled thread'}>
          <Label muted>{`${thread.turns} questions, ${thread.updatedAt.slice(0, 10)}`}</Label>
          <Button title="Open" accessibilityLabel={`Open thread ${thread.title}`} disabled={busy} onPress={() => { void controller.openThread(thread.id); }} />
          {state.confirming === thread.id && <Button title="Keep" onPress={controller.keep} />}
          <Button title={state.confirming === thread.id ? 'Delete, confirm' : 'Delete'} accessibilityLabel={`Delete thread ${thread.title}`} disabled={busy} onPress={() => { void controller.remove(thread.id); }} />
        </Section>)}
        {state.threads.length > 0 && <>
          {state.confirming === 'all' && <Button title="Keep all" onPress={controller.keep} />}
          <Button testID="threads-delete-all" title={state.confirming === 'all' ? `Delete all ${state.threads.length} threads, confirm` : 'Delete all threads'} disabled={busy} onPress={() => { void controller.remove('all'); }} />
        </>}
      </>}
  </Section>;
}
