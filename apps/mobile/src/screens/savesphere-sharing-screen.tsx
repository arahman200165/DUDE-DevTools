import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRouter } from 'expo-router';
import { itemRoute } from '../savesphere/item-route';
import { usePhoneOwner } from '../savesphere/owner/use-phone-owner';
import { createSharingController, type SharingController } from '../savesphere/sharing-ui/sharing-controller';
import { AI_POLICY_OPTIONS, CAPABILITY_LABELS, activityText, dateText, expiryText, linkStateText, targetKindLabel, targetName, viewsText } from '../savesphere/sharing-ui/share-model';
import { createSharingPort } from '../savesphere/sharing-ui/sharing-port';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Screen, Section } from '../ui/primitives';
import { Confirm, PasswordPrompt, Warning, useBoxStyle, useController } from '../ui/savesphere-sharing-parts';
import { Row, StatusLine } from '../ui/structure-parts';

/**
 * The Sharing screen on Android (32-SS6, Milestone 1083; PD-279): guests, shares, public links, sessions, open invites, names guests added, revoke and pause. It needs the Hub and the owner sign-in and keeps
 * nothing: every change is read back from the Hub. No link address is ever shown here.
 */
export function SaveSphereSharingScreen({ treatItemId = null }: { readonly treatItemId?: string | null }) {
  const { theme } = useWorkbench();
  const { runtime, snapshot } = useSaveSphere();
  const { owner, view } = usePhoneOwner();
  const [started, setStarted] = useState(false);
  useEffect(() => { void owner?.refresh(); }, [owner]);
  const controller = useMemo(() => (runtime === null || owner === null ? null : createSharingController(createSharingPort(owner, runtime.replica), owner)), [runtime, owner]);
  const connected = snapshot?.connected === true;
  const signedIn = view?.state === 'signed-in';
  useEffect(() => {
    if (controller === null || started || !connected || !signedIn) return;
    setStarted(true);
    void controller.load();
  }, [controller, started, connected, signedIn]);

  if (controller === null || view === null || view.state === 'unavailable') return <Screen><Label muted>Sharing is not available on this device.</Label></Screen>;
  const title = <Label accessibilityRole="header" style={{ fontSize: theme.metrics.textUi + theme.metrics.spaceNormal, fontWeight: '700' }}>Sharing</Label>;
  if (!started) return <Screen>
    {title}
    {!connected ? <Label accessibilityRole="alert" testID="sharing-offline">Your Hub is not connected. Sharing can only be changed while your Hub is reachable.</Label>
      : view.state === 'stored' ? <>
        <Label>Confirm it is you to manage sharing.</Label>
        <Button testID="sharing-unlock" title={view.busy ? 'Signing in…' : 'Unlock with biometrics'} selected disabled={view.busy} onPress={() => { void owner!.unlock(); }} />
        {view.message !== null && <Label accessibilityRole="alert">{view.message}</Label>}
      </> : <Label testID="sharing-signed-out">You are not signed in as the Hub owner on this phone. Sign in under Settings, Owner sign-in, then come back.</Label>}
  </Screen>;
  return <SharingBody controller={controller} title={title} treatItemId={treatItemId} />;
}

const policyText = (value: string): string => AI_POLICY_OPTIONS.find(option => option.value === value)?.label ?? value;

function SharingBody({ controller, title, treatItemId }: { readonly controller: SharingController; readonly title: React.ReactNode; readonly treatItemId: string | null }) {
  const { theme } = useWorkbench();
  const router = useRouter();
  const box = useBoxStyle();
  const state = useController(controller);
  const names = state.overview?.targets ?? [];
  const head = <>
    {title}
    <StatusLine error={state.notice?.kind === 'error' ? state.notice.text : null} message={state.busy ? 'Working…' : state.notice?.text ?? ''} />
    {state.passwordAsked && <PasswordPrompt busy={state.busy} onSubmit={password => { void controller.confirmPassword(password); }} onCancel={() => controller.cancelPassword()} />}
  </>;
  if (state.status !== 'ready') return <Screen>
    {head}
    {state.status === 'error' ? <Button title="Retry" onPress={() => { void controller.load(); }} /> : <ActivityIndicator accessibilityLabel="Loading" color={theme.colors.accent} />}
  </Screen>;
  const sharing = state.sharing;
  return <Screen>
    {head}
    <Button title="Refresh" disabled={state.busy} onPress={() => { void controller.load(); }} />
    {treatItemId !== null && <View style={box} testID="sharing-treat-item">
      <Label>A guest wrote in the item you came from. Treating it as yours needs your password.</Label>
      <Confirm testID="sharing-treat-as-mine" label="Treat as mine" question="Treat everything a guest wrote in that item as yours? AI features then read it as your own." disabled={state.busy} onConfirm={() => { void controller.treatAsMine({ kind: 'item', itemId: treatItemId }); }} />
    </View>}
    {sharing !== null && <View style={box} testID="sharing-switch">
      {sharing.paused ? <>
        <Warning>All sharing is paused. No guest or link can open anything.</Warning>
        <Confirm testID="sharing-resume" label="Resume sharing" question="Let guests and public links open what you share again?" disabled={state.busy} onConfirm={() => { void controller.setPaused(false); }} />
      </> : <>
        <Label>{sharing.enabled ? 'Sharing is on.' : 'Sharing is off.'}</Label>
        {!sharing.enabled && <Confirm testID="sharing-enable" label="Turn sharing on" question="Let the guests you invite and your public links open what you share?" disabled={state.busy} onConfirm={() => { void controller.setEnabled(); }} />}
        <Confirm testID="sharing-pause" label="Pause all sharing" question="Sign out every guest and close every public link now?" disabled={state.busy} onConfirm={() => { void controller.setPaused(true); }} />
      </>}
    </View>}

    <Section title="Recent guest activity">
      {(state.overview?.activity ?? []).slice(0, 30).map((entry, index) => <View key={index} style={{ gap: theme.metrics.spaceMicro }}>
        <Label>{`${controller.guestLabel(entry.guestId)} ${activityText(entry.actions)}${entry.collectionId !== null ? ` notebook “${entry.name}”` : ''} · ${new Date(entry.at).toLocaleString()}`}</Label>
        {entry.itemId !== null && <Button title={entry.name || 'Untitled'} hint="Open item" onPress={() => router.push(itemRoute(undefined, entry.itemId!))} />}
      </View>)}
      {(state.overview?.activity.length ?? 0) === 0 && <Label muted>No guest activity yet.</Label>}
    </Section>

    <Section title="Shares with people">
      {state.shares.map(share => <View key={share.id} style={box} testID="sharing-share">
        <Label style={{ fontWeight: '700' }}>{targetName(names, share.target)}</Label>
        <Label muted>{targetKindLabel(share.target)}</Label>
        <Label muted>{share.capabilities.map(capability => CAPABILITY_LABELS[capability]).join(', ') || 'Read only'}</Label>
        <Label muted>{`${expiryText(share.expiresAt)}. ${policyText(share.aiPolicy)}.`}</Label>
        <Label muted>{share.memberGuestIds.length === 0 ? 'Nobody has signed in to it yet.' : `People: ${share.memberGuestIds.map(guestId => controller.guestLabel(guestId)).join(', ')}`}</Label>
        <Confirm label="Stop sharing" describe={`Stop sharing ${targetName(names, share.target)}`} question="End this share for everyone in it?" disabled={state.busy} onConfirm={() => { void controller.revokeShare(share.id); }} />
      </View>)}
      {state.shares.length === 0 && <Label muted>Nothing is shared with people.</Label>}
    </Section>

    <Section title="Public links">
      {state.links.map(link => <View key={link.id} style={box} testID="sharing-link">
        <Label style={{ fontWeight: '700' }}>{targetName(names, link.target)}</Label>
        <Label muted>{targetKindLabel(link.target)}</Label>
        <Label muted>{`${linkStateText(link.state)}. ${expiryText(link.expiresAt)}. ${link.hasPassword ? 'Password' : 'No password'}.`}</Label>
        {link.expiresAt === null && <Warning>Never expires</Warning>}
        <Label muted>{`${viewsText(link)}; last viewed ${dateText(link.lastViewedAt)}.`}</Label>
        {state.access[link.id] === undefined ? <Button title="Daily visits" accessibilityLabel={`Daily visits of the link to ${targetName(names, link.target)}`} disabled={state.busy} onPress={() => { void controller.loadAccess(link.id); }} />
          : <View>
            {state.access[link.id]!.map(day => <Label key={day.day} muted>{`${day.day}: ${day.visits} visits, ${day.passwordFailures} wrong passwords`}</Label>)}
            {state.access[link.id]!.length === 0 && <Label muted>No visits recorded.</Label>}
          </View>}
        <Confirm label="Revoke link" describe={`Revoke the link to ${targetName(names, link.target)}`} question="Revoke this link? Its address can never be used again." disabled={state.busy} onConfirm={() => { void controller.revokeLink(link.id); }} />
      </View>)}
      {state.links.length === 0 && <Label muted>No public links.</Label>}
    </Section>

    <Section title="Guests and sessions">
      {state.guests.map(guest => <View key={guest.guestId} style={box} testID="sharing-guest">
        <Label style={{ fontWeight: '700' }}>{guest.displayName || guest.email}</Label>
        <Label muted>{guest.email}</Label>
        <Label muted>{`${guest.state === 'invited' ? 'Invited, not signed in yet' : `Last access ${dateText(guest.lastSeenAt)}`}. ${guest.shareIds.length} ${guest.shareIds.length === 1 ? 'share' : 'shares'}, ${guest.liveSessions} ${guest.liveSessions === 1 ? 'session' : 'sessions'}.`}</Label>
        <Row>
          {guest.liveSessions > 0 && <Button title="Sessions" accessibilityLabel={`Show the sessions of ${guest.email}`} disabled={state.busy} onPress={() => { void controller.loadSessions(guest.guestId); }} />}
          {guest.liveSessions > 0 && <Confirm label="Sign out" describe={`Sign ${guest.email} out everywhere`} question="Sign them out everywhere?" disabled={state.busy} onConfirm={() => { void controller.signOutAll(guest.guestId); }} />}
          <Confirm label="Remove guest" describe={`Remove the guest ${guest.email}`} question="Remove this guest? Their access, invites and sessions end." disabled={state.busy} onConfirm={() => { void controller.removeGuest(guest.guestId); }} />
        </Row>
        {state.sessions[guest.guestId]?.map(session => <View key={session.sessionId} style={{ gap: theme.metrics.spaceMicro }}>
          <Label muted>{`${session.userAgent ?? 'Unknown browser'}, ${session.ip ?? 'unknown address'}; last active ${new Date(session.lastActiveAt).toLocaleString()}`}</Label>
          <Confirm label="End session" question="Sign this one out?" disabled={state.busy} onConfirm={() => { void controller.signOut(guest.guestId, session.sessionId); }} />
        </View>)}
        {state.sessions[guest.guestId]?.length === 0 && <Label muted>No open sessions.</Label>}
      </View>)}
      {state.guests.length === 0 && <Label muted>No guests.</Label>}
    </Section>

    <Section title="Open invites">
      {state.invites.map(invite => <View key={invite.inviteId} style={box}>
        <Label>{invite.email}</Label>
        <Label muted>{`Expires ${dateText(invite.expiresAt)}`}</Label>
        <Confirm label="Cancel invite" describe={`Cancel the invite for ${invite.email}`} question="Cancel this invite?" disabled={state.busy} onConfirm={() => { void controller.revokeInvite(invite.inviteId); }} />
      </View>)}
      {state.invites.length === 0 && <Label muted>No open invites.</Label>}
    </Section>

    {state.overview !== null && (state.overview.guestNotebooks.length > 0 || state.overview.guestTags.length > 0) && <Section title="Names guests added">
      {state.overview.guestNotebooks.map(notebook => <View key={notebook.notebookId} style={box}>
        <Label>{`Notebook “${notebook.name}”`}</Label>
        <Confirm label="Treat as mine" describe={`Treat the notebook name ${notebook.name} as mine`} question="Treat this name as yours?" disabled={state.busy} onConfirm={() => { void controller.treatAsMine({ kind: 'notebook', notebookId: notebook.notebookId }); }} />
      </View>)}
      {state.overview.guestTags.map(tag => <View key={tag.tagId} style={box}>
        <Label>{`Tag #${tag.name}`}</Label>
        <Confirm label="Treat as mine" describe={`Treat the tag ${tag.name} as mine`} question="Treat this name as yours?" disabled={state.busy} onConfirm={() => { void controller.treatAsMine({ kind: 'tag', tagId: tag.tagId }); }} />
      </View>)}
    </Section>}
  </Screen>;
}
