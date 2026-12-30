import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SHARE_CAPABILITIES } from '@dude-devtools/savesphere/sharing/capabilities';
import { shareText } from '../kit/file-io';
import { usePhoneOwner } from '../savesphere/owner/use-phone-owner';
import { copySensitiveText } from '../savesphere/sharing-ui/sensitive-clipboard';
import type { SaveSphereRuntime } from '../savesphere/runtime';
import { createShareController, type ShareController } from '../savesphere/sharing-ui/share-controller';
import {
  AI_POLICY_OPTIONS, CAPABILITY_LABELS, CLOUDFLARE_NOTE, DOWNLOAD_NOTE, HISTORY_NOTE, INCLUDES_NOTE, LINK_EXPIRY_CHOICES, LINK_ONCE_NOTE, PUBLIC_LINK_NOTE, QUERY_NOTE, SHARE_EXPIRY_CHOICES, VIA_LABELS,
  addableGuests, canShareItem, expiryText, guestName, linkStateText, matchingPreset, membersOf, pendingInvitesOf, previewText, shareOptions, viewsText, type Candidate, type ShareKind,
} from '../savesphere/sharing-ui/share-model';
import { createSharingPort } from '../savesphere/sharing-ui/sharing-port';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label, Screen, Section } from '../ui/primitives';
import { Choice, Confirm, PasswordPrompt, Warning, useBoxStyle, useController } from '../ui/savesphere-sharing-parts';
import { Row, StatusLine } from '../ui/structure-parts';

/**
 * The Share screen of an item, notebook, view or saved search (32-SS6, Milestone 1083; PD-271 to PD-273, PD-277, PD-279, PD-283). It needs the Hub and the owner sign-in: nothing here is queued offline. It shows
 * one-time links, so its route is wrapped in the screenshot gate, and it opens no dialog window.
 */
export function SaveSphereShareScreen({ kind, id }: { readonly kind: ShareKind; readonly id: string }) {
  const { theme, snapshot: workbench } = useWorkbench();
  const { runtime, snapshot } = useSaveSphere();
  const { owner, view } = usePhoneOwner();
  const [subject, setSubject] = useState<{ readonly name: string } | { readonly missing: string } | null>(null);
  const [started, setStarted] = useState(false);
  useEffect(() => { void owner?.refresh(); }, [owner]);
  useEffect(() => {
    if (runtime === null) return undefined;
    let active = true;
    void subjectOf(runtime, kind, id).then(value => { if (active) setSubject(value); }).catch(() => { if (active) setSubject({ missing: 'This could not be read from this phone.' }); });
    return () => { active = false; };
  }, [runtime, kind, id]);
  const controller = useMemo(() => (runtime === null || owner === null ? null : createShareController(createSharingPort(owner, runtime.replica), owner, shareOptions(kind, id))), [runtime, owner, kind, id]);
  const connected = snapshot?.connected === true;
  const signedIn = view?.state === 'signed-in';
  const ready = controller !== null && subject !== null && 'name' in subject;
  useEffect(() => {
    if (!ready || started || !connected || !signedIn) return;
    setStarted(true);
    void controller.load();
  }, [ready, started, connected, signedIn, controller]);

  if (runtime === null || controller === null || view === null || view.state === 'unavailable') return <Screen><Label muted>Sharing is not available on this device.</Label></Screen>;
  if (subject === null) return <Screen><Label muted accessibilityLiveRegion="polite">Loading…</Label></Screen>;
  if ('missing' in subject) return <Screen><Section title="Share"><Label accessibilityRole="alert">{subject.missing}</Label></Section></Screen>;
  const title = <Label accessibilityRole="header" style={{ fontSize: theme.metrics.textUi + theme.metrics.spaceNormal, fontWeight: '700' }}>{`Share “${subject.name}”`}</Label>;
  if (!started) return <Screen>
    {title}
    {!connected ? <Label accessibilityRole="alert" testID="share-offline">Your Hub is not connected. Sharing can only be changed while your Hub is reachable.</Label>
      : view.state === 'stored' ? <>
        <Label>Confirm it is you to manage sharing.</Label>
        <Button testID="share-unlock" title={view.busy ? 'Signing in…' : 'Unlock with biometrics'} selected disabled={view.busy} onPress={() => { void owner!.unlock(); }} />
        {view.message !== null && <Label accessibilityRole="alert">{view.message}</Label>}
      </> : <Label testID="share-signed-out">You are not signed in as the Hub owner on this phone. Sign in under Settings, Owner sign-in, then come back.</Label>}
  </Screen>;
  return <ShareBody controller={controller} title={title} publicCa={workbench.connection.trustMode === 'public-ca'} options={shareOptions(kind, id).map(option => option.label)} />;
}

async function subjectOf(runtime: SaveSphereRuntime, kind: ShareKind, id: string): Promise<{ name: string } | { missing: string }> {
  const gone = { missing: 'This is not on this phone. Sync, then try again.' };
  if (kind === 'item') {
    const item = await runtime.replica.getItem(id);
    if (item === null) return gone;
    return canShareItem(item) ? { name: item.title || 'Untitled' } : { missing: 'Journal entries, flashcards and trashed items are never shared.' };
  }
  if (kind === 'notebook') {
    const found = (await runtime.replica.listCollections()).find(entry => entry.id === id);
    return found === undefined ? gone : { name: found.name };
  }
  const found = kind === 'view' ? (await runtime.replica.listViews()).find(entry => entry.id === id) : (await runtime.replica.listSavedSearches()).find(entry => entry.id === id);
  return found === undefined ? gone : { name: found.name };
}

function ShareBody({ controller, title, publicCa, options }: { readonly controller: ShareController; readonly title: React.ReactNode; readonly publicCa: boolean; readonly options: readonly string[] }) {
  const { theme } = useWorkbench();
  const state = useController(controller);
  const [tab, setTab] = useState<'people' | 'link'>('people');
  const prompt = state.passwordAsked && <PasswordPrompt busy={state.busy} onSubmit={password => { void controller.confirmPassword(password); }} onCancel={() => controller.cancelPassword()} />;
  const status = <StatusLine error={state.notice?.kind === 'error' ? state.notice.text : null} message={state.busy ? 'Working…' : state.notice?.text ?? ''} />;

  if (state.status !== 'ready') return <Screen>
    {title}
    {state.status === 'error' ? <>{status}{prompt}<Button title="Retry" onPress={() => { void controller.load(); }} /></> : <ActivityIndicator accessibilityLabel="Loading" color={theme.colors.accent} />}
  </Screen>;
  const sharing = state.sharing;
  return <Screen>
    {title}
    {sharing !== null && (!sharing.enabled || sharing.paused) && <Warning testID="share-off">{sharing.enabled ? 'All sharing is paused' : 'Sharing is off'}, so no guest or link can open anything until you {sharing.enabled ? 'resume it' : 'turn it on'} on the Sharing screen.</Warning>}
    {publicCa && <Label muted>{CLOUDFLARE_NOTE}</Label>}
    {options.length > 1 && <View accessibilityRole="radiogroup" accessibilityLabel="What to share">
      {options.map((label, index) => <Choice key={label} radio label={label} checked={state.optionIndex === index} disabled={state.busy} onPress={() => { setTab('people'); void controller.selectOption(index); }} />)}
    </View>}
    {state.previewStatus !== 'none' && <Section title="What this shares now">
      <Label accessibilityLiveRegion="polite">{state.previewStatus === 'loading' ? 'Counting what matches…' : state.previewStatus === 'error' || state.preview === null ? 'What matches could not be counted on this phone.' : previewText(state.preview.count, state.preview.more)}</Label>
      {state.preview?.titles.map((entry, index) => <Label key={`${index}:${entry}`} muted>• {entry}</Label>)}
      <Label muted>{QUERY_NOTE}</Label>
    </Section>}
    <Row>
      <Button testID="share-tab-people" title="People" selected={tab === 'people'} onPress={() => setTab('people')} />
      <Button testID="share-tab-link" title="Public link" selected={tab === 'link'} onPress={() => { setTab('link'); void controller.loadLinks(); }} />
    </Row>
    {status}
    {prompt}
    {tab === 'people' ? <People controller={controller} /> : <Links controller={controller} />}
  </Screen>;
}

/** A link shown once: copy it (marked sensitive; a long press cannot select it, so there is no unmarked copy) or hand it to the system share sheet. */
function OneTimeLink({ label, link, testID }: { readonly label: string; readonly link: string; readonly testID: string }) {
  const box = useBoxStyle();
  const [message, setMessage] = useState('');
  return <View style={box} testID={testID}>
    <Label style={{ fontWeight: '700' }}>{label} (shown only now)</Label>
    <Label mono>{link}</Label>
    <Row>
      <Button testID={`${testID}-copy`} title="Copy link" onPress={() => { void copySensitiveText(link).then(() => setMessage('Link copied.'), () => setMessage('The link could not be copied.')); }} />
      <Button testID={`${testID}-send`} title="Share link" onPress={() => { void shareText(link, label).catch(() => setMessage('The share sheet could not be opened.')); }} />
    </Row>
    <Label muted accessibilityLiveRegion="polite">{message}</Label>
  </View>;
}

function Includes({ rows, list, included, onToggle }: {
  readonly rows: readonly Candidate[]; readonly list: { readonly truncated: boolean; readonly unresolved: readonly { readonly text: string; readonly fromTitle: string }[] } | null;
  readonly included: readonly string[]; readonly onToggle: (itemId: string, on: boolean) => void;
}) {
  return <View>
    <Label accessibilityRole="header" style={{ fontWeight: '700' }}>Linked items to include</Label>
    <Label muted>{INCLUDES_NOTE}</Label>
    {rows.map(row => <Choice key={row.itemId} testID={`share-include-${row.itemId}`} label={`${row.title || 'Untitled'}${row.via.length > 0 ? ` (${row.via.map(v => VIA_LABELS[v]).join(', ')})` : ''}`}
      checked={included.includes(row.itemId)} onPress={() => onToggle(row.itemId, !included.includes(row.itemId))} />)}
    {rows.length === 0 && list !== null && <Label muted>Nothing else is linked from here.</Label>}
    {list?.truncated === true && <Label muted>The list is cut short: not every linked item is shown.</Label>}
    {list !== null && list.unresolved.length > 0 && <View>
      <Label muted>{`${list.unresolved.length} typed ${list.unresolved.length === 1 ? 'link names' : 'links name'} no item and stay as typed:`}</Label>
      {list.unresolved.slice(0, 20).map((link, index) => <Label key={index} muted>• “{link.text}” in {link.fromTitle || 'Untitled'}</Label>)}
    </View>}
  </View>;
}

function People({ controller }: { readonly controller: ShareController }) {
  const state = useController(controller);
  const box = useBoxStyle();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const share = controller.share();
  const draft = state.draft;
  const preset = matchingPreset(state.presets, draft.capabilities);
  const members = share === null ? [] : membersOf(share, state.guests);
  const pending = share === null ? [] : pendingInvitesOf(share, state.invites);
  const addable = addableGuests(share, state.guests);
  const mailFrom = state.inviteMail?.accounts.find(account => account.id === state.inviteMail?.accountId);
  return <>
    {state.shares.length > 0 && <Row>
      {state.shares.map((entry, index) => <Button key={entry.id} title={`Share ${index + 1} (${entry.memberGuestIds.length} ${entry.memberGuestIds.length === 1 ? 'person' : 'people'})`} selected={state.selectedId === entry.id} onPress={() => controller.select(entry.id)} />)}
      <Button title="New share" selected={state.selectedId === null} onPress={() => controller.select(null)} />
    </Row>}
    <Section title="What they can do (reading is always allowed)">
      <Row>
        {state.presets.map(entry => <Button key={entry.id} title={entry.name} accessibilityLabel={`Preset ${entry.name}`} selected={preset === entry.id} onPress={() => controller.applyPreset(entry.id)} />)}
        {preset === '' && <Label muted>Custom</Label>}
      </Row>
      <View>{SHARE_CAPABILITIES.map(capability => <Choice key={capability} testID={`share-capability-${capability}`} label={CAPABILITY_LABELS[capability]} checked={draft.capabilities.includes(capability)}
        onPress={() => controller.toggleCapability(capability, !draft.capabilities.includes(capability))} />)}</View>
      <Label muted>{HISTORY_NOTE}</Label>
      <Label muted>{DOWNLOAD_NOTE}</Label>
    </Section>
    <Section title="Access ends">
      <View accessibilityRole="radiogroup">
        {share?.expiresAt != null && <Choice radio label={expiryText(share.expiresAt)} checked={draft.expiry === 'keep'} onPress={() => controller.patch({ expiry: 'keep' })} />}
        {SHARE_EXPIRY_CHOICES.map(choice => <Choice key={choice.value} radio testID={`share-expiry-${choice.value}`} label={choice.label} checked={draft.expiry === choice.value} onPress={() => controller.patch({ expiry: choice.value })} />)}
      </View>
      {draft.expiry === 'date' && <Field label="Expiry date (YYYY-MM-DD)" value={draft.date} onChangeText={date => controller.patch({ date })} autoCorrect={false} autoCapitalize="none" keyboardType="numbers-and-punctuation" maxLength={10} />}
    </Section>
    <Section title="AI and guest writing">
      <View accessibilityRole="radiogroup">{AI_POLICY_OPTIONS.map(option => <Choice key={option.value} radio testID={`share-ai-${option.value}`} label={option.label} checked={draft.aiPolicy === option.value} onPress={() => controller.patch({ aiPolicy: option.value })} />)}</View>
    </Section>
    {state.candidatesError !== null ? <Label accessibilityRole="alert">The linked items could not be listed. {state.candidatesError}</Label>
      : <Includes rows={controller.includeRows()} list={state.candidates} included={draft.included} onToggle={(itemId, on) => controller.toggleIncluded(itemId, on)} />}
    <Row>
      <Button testID="share-save" title={share === null ? 'Create share' : 'Save changes'} selected disabled={state.busy || !controller.dirty()} onPress={() => { void controller.save(); }} />
      {share !== null && <Confirm testID="share-stop" label="Stop sharing" question="End this share for everyone in it?" disabled={state.busy} onConfirm={() => { void controller.stopSharing(); }} />}
    </Row>
    <Section title="People">
      <Field label="Email" testID="share-email" value={email} onChangeText={setEmail} autoCorrect={false} autoCapitalize="none" keyboardType="email-address" autoComplete="off" maxLength={254} />
      <Field label="Name (optional)" value={name} onChangeText={setName} autoCorrect={false} maxLength={80} />
      <Button testID="share-invite" title="Create invite link" disabled={state.busy || email.trim() === ''} onPress={() => { void controller.invite(email, name); }} />
      <Label muted>{mailFrom === undefined ? 'The Hub emails invites only after you allow an account (on the Hub or desktop). Otherwise share the link yourself.' : `New invites are emailed from ${mailFrom.accountHint}.`}</Label>
      <Label muted>They sign in with that Google account. The link works once and for 7 days.</Label>
      {state.inviteLink !== null && <>
        <OneTimeLink testID="share-invite-link" label={`Invite link for ${state.inviteLink.email}`} link={state.inviteLink.link} />
        <Label accessibilityLiveRegion="polite">{state.inviteLink.delivery}</Label>
      </>}
      {addable.length > 0 && <View>
        <Label muted>Add someone who has signed in before</Label>
        <Row>{addable.map(guest => <Button key={guest.guestId} title={`Add ${guestName(guest)}`} accessibilityLabel={`Add ${guest.email}`} disabled={state.busy} onPress={() => { void controller.addGuest(guest.guestId); }} />)}</Row>
      </View>}
      {members.map(member => <View key={member.guestId} style={box}>
        <Label>{guestName(member)}</Label>
        <Label muted>{member.email}</Label>
        <Confirm label="Remove" describe={`Remove ${member.email}`} question="Remove their access?" disabled={state.busy} onConfirm={() => { void controller.removeMember(member.guestId); }} />
      </View>)}
      {pending.map(invite => <View key={invite.inviteId} style={box}>
        <Label>{invite.email}</Label>
        <Label muted>Invited, not signed in yet</Label>
        <Confirm label="Cancel invite" describe={`Cancel the invite for ${invite.email}`} question="Cancel this invite?" disabled={state.busy} onConfirm={() => { void controller.revokeInvite(invite.inviteId); }} />
      </View>)}
      {members.length === 0 && pending.length === 0 && <Label muted>Nobody yet.</Label>}
    </Section>
  </>;
}

function Links({ controller }: { readonly controller: ShareController }) {
  const { theme } = useWorkbench();
  const state = useController(controller);
  const box = useBoxStyle();
  const form = state.form;
  return <>
    <Label muted>{PUBLIC_LINK_NOTE}</Label>
    {state.linksStatus === 'loading' && <ActivityIndicator accessibilityLabel="Loading links" color={theme.colors.accent} />}
    {state.linksStatus === 'error' && <Button title="Retry" onPress={() => { void controller.loadLinks(); }} />}
    {state.linksStatus === 'ready' && <>
      {state.links.map((link, index) => <View key={link.id} style={box} testID="share-link">
        <Label>{`Link ${index + 1}: ${linkStateText(link.state)}, ${viewsText(link)}, ${link.hasPassword ? 'password' : 'no password'}, ${link.stripMetadata ? 'photo metadata removed' : 'photo metadata kept'}${link.hideDownloads ? ', downloads hidden' : ''}. ${expiryText(link.expiresAt)}.`}</Label>
        {link.expiresAt === null && <Warning>Never expires</Warning>}
        <Confirm label="Revoke" describe={`Revoke link ${index + 1}`} question="Stop this link working?" disabled={state.busy} onConfirm={() => { void controller.revokeLink(link.id); }} />
      </View>)}
      {state.links.length === 0 && <Label muted>No public link for this.</Label>}
      <Label muted>{LINK_ONCE_NOTE}</Label>
      {state.created !== null && <OneTimeLink testID="share-link-created" label="New public link" link={state.created} />}
      <Section title="New public link">
        <Field label="Password (optional, 8 characters or more)" testID="share-link-password" value={form.password} onChangeText={password => controller.patchForm({ password })} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" maxLength={256} />
        <Label>Expires</Label>
        <View accessibilityRole="radiogroup">{LINK_EXPIRY_CHOICES.map(choice => <Choice key={choice.value} radio testID={`share-link-expiry-${choice.value}`} label={choice.label} checked={form.expiry === choice.value} onPress={() => controller.patchForm({ expiry: choice.value })} />)}</View>
        {form.expiry === 'never' && <Warning>Works until you revoke it</Warning>}
        <Field label="View limit (optional, one per visit)" value={form.viewLimit} onChangeText={viewLimit => controller.patchForm({ viewLimit })} keyboardType="number-pad" maxLength={7} />
        <Choice testID="share-link-strip" label="Remove photo metadata (location, camera details) from JPEG, PNG and WebP. Other image types are not served; PDF, audio and video are served as stored." checked={form.stripMetadata} onPress={() => controller.patchForm({ stripMetadata: !form.stripMetadata })} />
        <Choice testID="share-link-hide" label="Hide downloads (a deterrent only: what can be seen can be copied)" checked={form.hideDownloads} onPress={() => controller.patchForm({ hideDownloads: !form.hideDownloads })} />
        <Includes rows={state.linkCandidates?.items ?? []} list={state.linkCandidates} included={form.included} onToggle={(itemId, on) => controller.toggleLinkIncluded(itemId, on)} />
        <Button testID="share-link-create" title="Create public link" selected disabled={state.busy} onPress={() => { void controller.createLink(); }} />
      </Section>
    </>}
  </>;
}
