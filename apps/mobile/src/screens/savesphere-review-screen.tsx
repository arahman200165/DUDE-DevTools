import { useCallback, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import type { DeckRow, QueueResult } from '../savesphere/structure-reads';
import { deviceTimeZone } from '../savesphere/structure-ui/agenda-model';
import { errorText } from '../savesphere/structure-ui/errors';
import { KIND_LABELS, canUndo, cardText, currentCard, deckRows, isFinished, limitsText, progressText, rate, ratingButtons, reveal, startSession, undoLast } from '../savesphere/structure-ui/review-model';
import type { Rating, ReviewSession } from '../savesphere/structure-ui/review-model';
import { useStructure } from '../savesphere/structure-ui/use-structure';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Screen, Section } from '../ui/primitives';
import { Row, StatusLine, useAction } from '../ui/structure-parts';

/**
 * The review session on Android (32-SS5, Milestone 1021; PD-250): the decks of this phone, the day's queue within the default daily limits, the answer on demand, four ratings that each show the interval they would give,
 * and Undo for the last rating. The schedule is computed on this phone (FSRS over the review log), so a session works with no network and the Hub receives the reviews at the next sync.
 */
export function SaveSphereReviewScreen() {
  const { theme } = useWorkbench();
  const { port, revision, ready } = useStructure();
  const tz = useMemo(deviceTimeZone, []);
  const [decks, setDecks] = useState<readonly DeckRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deckId, setDeckId] = useState<string | null>(null);
  const [queue, setQueue] = useState<QueueResult | null>(null);
  const [session, setSession] = useState<ReviewSession | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const action = useAction();

  useEffect(() => {
    if (session !== null) return undefined;
    let active = true;
    port.decks(tz).then(rows => { if (active) { setDecks(rows); setLoadError(null); } }).catch(issue => { if (active) setLoadError(errorText(issue)); });
    return () => { active = false; };
  }, [port, tz, revision, session]);

  const start = useCallback((id: string | null): void => { void action.run(async () => {
    const result = await port.queue(id, tz);
    setDeckId(id); setQueue(result); setMessage(result.queue.length === 0 ? 'Nothing is due in this deck right now.' : null);
    setSession(result.queue.length === 0 ? null : startSession(result.queue, Date.now()));
  }); }, [action, port, tz]);

  const doRate = (rating: Rating): void => {
    if (session === null) return;
    const next = rate(session, rating, Date.now());
    if (next === null) return;
    void action.run(async () => { await port.review(next.call.itemId, next.call.ordinal, next.call.rating, next.call.durationMs); setSession(next.session); setMessage(null); });
  };
  const doUndo = (): void => {
    if (session === null) return;
    const back = undoLast(session, Date.now());
    if (back === null) return;
    void action.run(async () => { await port.undoReview(back.call.itemId, back.call.ordinal); setSession(back.session); setMessage('Undid the last rating.'); });
  };
  const leave = (): void => { setSession(null); setQueue(null); setMessage(null); action.clear(); };

  if (!ready) return <Screen><Label muted>SaveSphere is not available on this device.</Label></Screen>;

  if (session === null) {
    const rows = decks === null ? [] : deckRows(decks);
    return <Screen>
      <Label accessibilityRole="header" style={{ fontSize: theme.metrics.textUi + theme.metrics.spaceNormal, fontWeight: '700' }}>Review</Label>
      <Label muted>Flashcards are scheduled on this phone, so reviewing works without a connection.</Label>
      <StatusLine error={action.error ?? loadError} message={message} />
      <Button testID="review-all" title="Review all decks" hint="Starts today's queue" disabled={action.busy || decks === null || decks.length === 0} onPress={() => start(null)} />
      <Section title="Decks">
        {decks !== null && rows.length === 0 && <Label muted>No decks on this phone yet. Make cards from a note on the desktop app or the Hub, then sync.</Label>}
        {rows.map(row => <View key={row.id} style={{ gap: theme.metrics.spaceMicro, paddingLeft: row.depth * theme.metrics.spacePanel }}>
          <Label style={{ fontWeight: '600' }}>{row.name}</Label>
          <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{row.counts}</Label>
          <Row><Button title="Review" accessibilityLabel={`Review ${row.name}. ${row.counts}`} disabled={action.busy} onPress={() => start(row.id)} /></Row>
        </View>)}
      </Section>
    </Screen>;
  }

  const card = currentCard(session);
  return <Screen>
    <Label accessibilityRole="header" accessibilityLiveRegion="polite" style={{ fontSize: theme.metrics.textUi + theme.metrics.spaceNormal, fontWeight: '700' }}>{progressText(session)}</Label>
    {queue !== null && <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{limitsText(queue)}</Label>}
    <StatusLine error={action.error} message={message} />
    {card !== null && <>
      <Section title={`${card.title.trim() === '' ? 'Untitled' : card.title} · ${KIND_LABELS[card.kind]}`}>
        <Label accessibilityLabel={`Front. ${cardText(card.front)}`} selectable style={{ fontSize: theme.metrics.textUi + theme.metrics.spaceMicro }}>{cardText(card.front)}</Label>
        {session.revealed && <View style={{ gap: theme.metrics.spaceMicro }}>
          <Label muted style={{ fontSize: theme.metrics.textUiSm }}>Answer</Label>
          <Label accessibilityLabel={`Answer. ${cardText(card.back) || 'This card has no back on this phone yet.'}`} selectable style={{ fontSize: theme.metrics.textUi + theme.metrics.spaceMicro }}>{cardText(card.back) || 'This card has no back on this phone yet. Open its note while connected, then sync.'}</Label>
        </View>}
      </Section>
      {!session.revealed
        ? <Button testID="review-show" title="Show answer" disabled={action.busy} onPress={() => setSession(reveal(session))} />
        : <Row>{ratingButtons(card).map(button => <Button key={button.rating} testID={`review-rate-${button.rating}`} title={button.interval === '' ? button.name : `${button.name} ${button.interval}`} accessibilityLabel={button.accessibilityLabel} hint={button.hint} disabled={action.busy} onPress={() => doRate(button.rating)} />)}</Row>}
    </>}
    {isFinished(session) && <Section title="Session finished">
      <Label>You reviewed {session.rated.length} {session.rated.length === 1 ? 'card' : 'cards'}.</Label>
      <Row><Button title="Check for more" hint="Cards you answered Again may be due again" disabled={action.busy} onPress={() => start(deckId)} /></Row>
    </Section>}
    <Row>
      <Button testID="review-undo" title="Undo" accessibilityLabel="Undo the last rating" disabled={action.busy || !canUndo(session)} onPress={doUndo} />
      <Button title="Back to decks" onPress={leave} />
    </Row>
  </Screen>;
}
