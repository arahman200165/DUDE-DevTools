import { useReducer, useState } from 'react';
import { View } from 'react-native';
import { SAVESPHERE_VAULT_TOKEN_TTL_SECONDS } from '@dude-devtools/contracts/hub';
import { vaultSecurityNotes } from '../savesphere/vault/model';
import { useWorkbench } from '../state/workbench-provider';
import {
  IDLE, boundsOf, budgetText, canConfirm, canTurnOff, describeReplica, flowIsBusy, formatBudget, isReplicating, parseBudgetGiB, reduceReplicaFlow, replicaActionError, statusFacts, summarizePreview,
  unsentEdits, wipeWording, type ReplicaFlow,
} from '../savesphere/replica-settings';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { ActionButton, Button, Field, Label, Screen, Section } from '../ui/primitives';
import { SaveSphereNotifyPreferences } from '../ui/savesphere-notify-preferences';
import { SaveSphereReminderNotifications } from '../ui/savesphere-reminder-notifications';
import { SaveSphereScanSettingsLine } from '../ui/savesphere-scan';
import { toneColor } from '../ui/savesphere-parts';
import { SaveSphereTransferSection } from '../ui/savesphere-transfer';
import { SaveSphereWorkDevice } from '../ui/savesphere-work-device';

/**
 * Settings > SaveSphere on Android (Milestone 880, PD-171, PD-174): the category's own consent flow. Turn on, review what a first sync would copy and the budget, confirm
 * (nothing downloads before that), change the budget, turn off and keep the copy, or delete it in two steps (three when unsent edits exist). All rules are in
 * `replica-settings.ts`; this screen renders what `reduceReplicaFlow` allows and never calls the runtime for a step the reducer refused.
 */
export function SaveSphereSettingsScreen() {
  const { theme, actions, snapshot: workbench } = useWorkbench();
  const { runtime, snapshot } = useSaveSphere();
  const [flow, dispatch] = useReducer(reduceReplicaFlow, IDLE as ReplicaFlow);
  const [budgetInput, setBudgetInput] = useState('');
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  if (runtime === null || snapshot === null) return <Screen><Section title="SaveSphere"><Label muted>{runtime === null ? 'SaveSphere is not available in this build.' : 'Reading this device…'}</Label></Section></Screen>;
  const headline = describeReplica(snapshot);
  const facts = statusFacts(snapshot);
  const replicating = isReplicating(snapshot);
  const busy = flowIsBusy(flow);
  const fail = (cause: unknown, event: Parameters<typeof dispatch>[0] = { type: 'failed' }) => { setError(replicaActionError(cause)); dispatch(event); };

  const enable = async () => {
    setError(undefined); setNotice(undefined);
    dispatch({ type: 'enable-clicked' });
    try {
      const preview = await runtime.beginEnable();
      setBudgetInput(budgetText(preview.budgetBytes));
      dispatch({ type: 'preview-ready', preview });
    } catch (cause) { fail(cause); }
  };
  const editBudget = (text: string) => {
    setBudgetInput(text);
    if (flow.step !== 'preview') return;
    const parsed = parseBudgetGiB(text, boundsOf(flow.preview));
    if (parsed.ok) dispatch({ type: 'budget-edited', budgetBytes: parsed.bytes });
  };
  const refresh = async () => {
    if (flow.step !== 'preview') return;
    const parsed = parseBudgetGiB(budgetInput, boundsOf(flow.preview));
    if (!parsed.ok) { setError(parsed.message); return; }
    setError(undefined);
    dispatch({ type: 'budget-edited', budgetBytes: parsed.bytes });
    dispatch({ type: 'refresh-clicked' });
    try { dispatch({ type: 'preview-ready', preview: await runtime.refreshPreview(parsed.bytes) }); } catch (cause) { fail(cause); }
  };
  const confirm = async () => {
    if (!canConfirm(flow) || flow.step !== 'preview') return;
    const budget = flow.budgetBytes;
    dispatch({ type: 'confirm-clicked' });
    try { await runtime.confirm(budget); dispatch({ type: 'confirmed' }); setNotice('SaveSphere is on. Copying starts now and continues while DUDE-DevTools is open on screen.'); }
    catch (cause) { fail(cause); }
  };
  const wipe = async (discard: boolean) => {
    dispatch({ type: 'wipe-confirmed' });
    try { await runtime.deleteLocalCopy({ discardPending: discard }); dispatch({ type: 'wiped' }); setNotice('The local SaveSphere copy was deleted.'); }
    catch (cause) {
      if (!discard && (cause as { code?: unknown } | null)?.code === 'pending-changes') { dispatch({ type: 'wipe-kept' }); return; }
      fail(cause);
    }
  };
  const changeBudget = async () => {
    const parsed = parseBudgetGiB(budgetInput || budgetText(snapshot.state.budgetBytes));
    if (!parsed.ok) return { ok: false as const, reason: parsed.message };
    try { await runtime.setBudget(parsed.bytes); setNotice(`Storage budget is ${formatBudget(parsed.bytes)}. Unpinned attachments are removed on the next sync if the copy is over it.`); return { ok: true as const, value: undefined }; }
    catch (cause) { return { ok: false as const, reason: replicaActionError(cause) }; }
  };

  const summary = flow.step === 'preview' || flow.step === 'starting' ? summarizePreview(flow.preview) : null;
  const parsedBudget = flow.step === 'preview' ? parseBudgetGiB(budgetInput, boundsOf(flow.preview)) : null;
  return <Screen>
    <Section title="SaveSphere on this device">
      <Label style={{ color: toneColor(theme, headline.tone), fontWeight: '700' }} accessibilityLiveRegion="polite">{headline.label}</Label>
      <Label>{headline.detail}</Label>
      <Label muted>Android syncs only while DUDE-DevTools is open on screen, never in the background. The vault is never copied to this device.</Label>
      {facts.map(fact => <Label key={fact.label} muted>{fact.label}: {fact.value}</Label>)}
      {replicating && <ActionButton title="Sync now" disabled={!snapshot.connected} onPress={() => actions.syncNow()} />}
    </Section>
    <SaveSphereScanSettingsLine />
    <SaveSphereReminderNotifications />
    <SaveSphereNotifyPreferences />
    <SaveSphereWorkDevice />
    <SaveSphereTransferSection connection={workbench.connection} />
    <Section title="Android security for the vault">
      {vaultSecurityNotes(SAVESPHERE_VAULT_TOKEN_TTL_SECONDS).map(line => <Label key={line} muted>{line}</Label>)}
    </Section>
    {notice !== undefined && <Label accessibilityLiveRegion="polite">{notice}</Label>}
    {error !== undefined && <Label accessibilityRole="alert" style={{ color: theme.status.error }}>! {error}</Label>}

    {!replicating && flow.step === 'idle' && <Section title="Turn on SaveSphere">
      <Label>Copy your notes and files to this phone so they open and search offline. You will see exactly what would be copied, and choose a storage budget, before anything is downloaded.</Label>
      <ActionButton title="Turn on and review what to copy" disabled={!snapshot.connected} onPress={async () => { await enable(); return { ok: true, value: undefined }; }} />
      {!snapshot.connected && <Label muted>Connect this device to your Hub first (Environment & Hub).</Label>}
    </Section>}
    {flow.step === 'preparing' && <Label accessibilityLiveRegion="polite">Asking your Hub what would be copied…</Label>}
    {summary !== null && (flow.step === 'preview' || flow.step === 'starting') && <Section title="Review before copying">
      {summary.rows.map(row => <Label key={row.label}>{row.label}: {row.value}</Label>)}
      <Label style={{ fontWeight: '700' }}>{summary.fitSentence}</Label>
      {summary.notes.map(note => <Label key={note} muted>{note}</Label>)}
      <Field label="Storage budget (GiB)" value={budgetInput} onChangeText={editBudget} keyboardType="decimal-pad" autoCorrect={false} />
      {parsedBudget !== null && !parsedBudget.ok && <Label accessibilityRole="alert" style={{ color: theme.status.error }}>! {parsedBudget.message}</Label>}
      {flow.step === 'preview' && flow.preview.budgetBytes !== flow.budgetBytes && <Label muted>This preview is for {formatBudget(flow.preview.budgetBytes)}. Refresh it for {formatBudget(flow.budgetBytes)} before confirming.</Label>}
      <Button title="Refresh preview for this budget" disabled={flow.step !== 'preview' || busy} onPress={() => { void refresh(); }} />
      <Button title={flow.step === 'starting' ? 'Starting…' : 'Confirm and start copying'} selected disabled={!canConfirm(flow)} onPress={() => { void confirm(); }} />
      <Button title="Cancel" disabled={busy || flow.step === 'starting'} onPress={() => dispatch({ type: 'cancel' })} />
      <Label muted>Cancel keeps SaveSphere set up but copies nothing; open Turn on again to finish later.</Label>
    </Section>}

    {replicating && flow.step === 'idle' && <Section title="Storage budget">
      <Label>The budget is {formatBudget(snapshot.state.budgetBytes)}. Notes and metadata are never removed to make room; unpinned attachments are, least recently used first.</Label>
      <Field label="Storage budget (GiB)" value={budgetInput || budgetText(snapshot.state.budgetBytes)} onChangeText={setBudgetInput} keyboardType="decimal-pad" autoCorrect={false} />
      <ActionButton title="Change budget" onPress={changeBudget} />
    </Section>}

    {flow.step === 'idle' && canTurnOff(snapshot) && <Section title="Turn off">
      <Label muted>Stops copying and tells your Hub. Everything already on this device stays and stays readable.</Label>
      <ActionButton title="Turn off, keep local copy" onPress={async () => {
        try { await runtime.turnOff(); setNotice('SaveSphere is off. Your local copy was kept.'); return { ok: true, value: undefined }; }
        catch (cause) { return { ok: false, reason: replicaActionError(cause) }; }
      }} />
    </Section>}

    {flow.step === 'idle' && snapshot.hasLocalCopy && <Section title="Delete local copy">
      <Label muted>Removes every SaveSphere note, search index and downloaded attachment from this device. Nothing is deleted from your Hub.</Label>
      <Button title="Delete local copy…" onPress={() => dispatch({ type: 'wipe-clicked', unsent: unsentEdits(snapshot) })} />
    </Section>}
    {(flow.step === 'wipe-confirm' || flow.step === 'wipe-discard-confirm' || flow.step === 'wiping') && <Section title={wipeWording(flow).title}>
      <Label>{wipeWording(flow).body}</Label>
      {flow.step === 'wipe-confirm' && flow.unsent > 0 && <Label style={{ color: theme.status.warning }}>{flow.unsent} unsent {flow.unsent === 1 ? 'change' : 'changes'} on this device would be asked about next.</Label>}
      <View style={{ gap: theme.metrics.spaceNormal }}>
        <Button title={flow.step === 'wiping' ? 'Deleting…' : wipeWording(flow).action} disabled={flow.step === 'wiping'} onPress={() => { void wipe(flow.step === 'wipe-discard-confirm'); }} />
        <Button title="Keep the local copy" disabled={flow.step === 'wiping'} onPress={() => dispatch({ type: 'cancel' })} />
      </View>
    </Section>}
  </Screen>;
}
