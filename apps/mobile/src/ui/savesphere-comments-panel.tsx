import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { COMMENT_BODY_MAX, anchorView, authorLine, canPost, commentError, splitThreads, type Passage } from '../savesphere/sharing-ui/comments-model';
import type { ReplicaCommentThread, ReplicaItemType } from '../savesphere/types';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label, Section } from './primitives';
import { Confirm, useBoxStyle } from './savesphere-sharing-parts';
import { Row, StatusLine } from './structure-parts';

/**
 * An item's comments on Android (32-SS6, Milestone 1083; PD-276). Read from and written to this phone's replica, so they work offline and signed out: every change is queued and sent by the next sync. A guest's
 * name is the one the Hub set. Comment text is drawn as plain text only.
 */
export function SaveSphereCommentsPanel({ itemId, itemType, passages, viewablePdfs, onOpenBlock }: {
  readonly itemId: string; readonly itemType: ReplicaItemType; readonly passages: readonly Passage[]; readonly viewablePdfs: ReadonlySet<string>; readonly onOpenBlock: (blockId: string) => void;
}) {
  const { actions } = useWorkbench();
  const { runtime, revision, snapshot } = useSaveSphere();
  const [threads, setThreads] = useState<readonly ReplicaCommentThread[] | null>(null);
  const [draft, setDraft] = useState('');
  const [showResolved, setShowResolved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  useEffect(() => {
    if (runtime === null) return undefined;
    let active = true;
    runtime.replica.listCommentThreads(itemId).then(list => { if (active) setThreads(list); }).catch(issue => { if (active) setError(commentError(issue)); });
    return () => { active = false; };
  }, [runtime, itemId, revision]);

  if (runtime === null || threads === null) return error === null ? null : <Label accessibilityRole="alert">{error}</Label>;
  const edits = runtime.replica.ownerEdits;
  /** One write at a time; a sync is asked for afterwards and simply does nothing while offline. */
  const write = async (work: () => Promise<unknown>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true; setBusy(true); setError(null);
    try {
      await work();
      void actions.syncNow().catch(() => undefined);
      return true;
    } catch (issue) { setError(commentError(issue)); return false; }
    finally { running.current = false; setBusy(false); }
  };
  const { open, resolved } = splitThreads(threads);
  const offline = snapshot?.connected !== true;
  const thread = (entry: ReplicaCommentThread) => <Thread key={entry.id} thread={entry} itemId={itemId} itemType={itemType} passages={passages} viewablePdfs={viewablePdfs} onOpenBlock={onOpenBlock} busy={busy}
    onReply={body => write(() => edits.replyToThread({ itemId, threadId: entry.id, body }))}
    onResolve={value => { void write(() => edits.setThreadResolved({ itemId, threadId: entry.id, resolved: value })); }}
    onEdit={(commentId, body) => write(() => edits.editComment({ itemId, commentId, body }))}
    onDelete={commentId => { void write(() => edits.deleteComment({ itemId, commentId })); }} />;

  return <Section title={`Comments (${open.length} open)`}>
    {offline && <Label muted>Comments you write now are saved on this phone and sent when your Hub is reachable.</Label>}
    <StatusLine error={error} />
    {open.map(thread)}
    {resolved.length > 0 && <Button testID="comments-resolved" title={showResolved ? 'Hide resolved' : `Show ${resolved.length} resolved`} onPress={() => setShowResolved(value => !value)} />}
    {showResolved && resolved.map(thread)}
    <Field label="New comment on this item" testID="comment-new" value={draft} onChangeText={setDraft} multiline maxLength={COMMENT_BODY_MAX} />
    <Button testID="comment-post" title="Post comment" disabled={busy || !canPost(draft)} onPress={() => { void write(() => edits.createCommentThread({ itemId, anchor: { kind: 'item' }, body: draft })).then(ok => { if (ok) setDraft(''); }); }} />
  </Section>;
}

function Thread({ thread, itemId, itemType, passages, viewablePdfs, onOpenBlock, busy, onReply, onResolve, onEdit, onDelete }: {
  readonly thread: ReplicaCommentThread; readonly itemId: string; readonly itemType: ReplicaItemType; readonly passages: readonly Passage[]; readonly viewablePdfs: ReadonlySet<string>;
  readonly onOpenBlock: (blockId: string) => void; readonly busy: boolean; readonly onReply: (body: string) => Promise<boolean>; readonly onResolve: (resolved: boolean) => void;
  readonly onEdit: (commentId: string, body: string) => Promise<boolean>; readonly onDelete: (commentId: string) => void;
}) {
  const { theme } = useWorkbench();
  const router = useRouter();
  const box = useBoxStyle();
  const [reply, setReply] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ readonly id: string; readonly body: string } | null>(null);
  const where = anchorView(thread, { id: itemId, type: itemType }, passages, viewablePdfs);
  return <View style={box} testID={`comment-thread-${thread.id}`}>
    {where.label !== null && <Label muted>{where.label}</Label>}
    {thread.quote !== '' && <View style={{ borderLeftWidth: theme.metrics.focusWidth, borderLeftColor: theme.colors.border, paddingLeft: theme.metrics.spaceNormal }}>
      <Label muted accessibilityLabel={`Quoted: ${thread.quote}`} numberOfLines={6}>{thread.quote}</Label>
    </View>}
    {where.jump !== null && <Button title={where.jump.label} onPress={() => { const jump = where.jump!; if (jump.kind === 'block') onOpenBlock(jump.blockId); else router.push(jump.route); }} />}
    {thread.resolved !== null && <Label muted>{`Resolved by ${thread.resolved.by.name}`}</Label>}
    {thread.comments.map(comment => <View key={comment.id} style={{ gap: theme.metrics.spaceMicro }}>
      <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{authorLine(comment)}</Label>
      {editing?.id === comment.id ? <>
        <Field label="Edit your comment" value={editing.body} onChangeText={body => setEditing({ id: comment.id, body })} multiline maxLength={COMMENT_BODY_MAX} />
        <Row>
          <Button title="Cancel" accessibilityLabel="Cancel editing" onPress={() => setEditing(null)} />
          <Button title="Save" accessibilityLabel="Save the comment" disabled={busy || !canPost(editing.body)} onPress={() => { void onEdit(comment.id, editing.body).then(ok => { if (ok) setEditing(null); }); }} />
        </Row>
      </> : <Label selectable>{comment.body}</Label>}
      {editing?.id !== comment.id && <Row>
        {comment.mine && <Button title="Edit" accessibilityLabel="Edit your comment" onPress={() => setEditing({ id: comment.id, body: comment.body })} />}
        <Confirm label="Delete" describe={`Delete the comment by ${comment.mine ? 'you' : comment.author.name}`} question="Delete this comment? It cannot be brought back." disabled={busy} onConfirm={() => onDelete(comment.id)} />
      </Row>}
    </View>)}
    {reply !== null && <Field label="Reply" value={reply} onChangeText={setReply} multiline autoFocus maxLength={COMMENT_BODY_MAX} />}
    <Row>
      {reply === null ? <Button title="Reply" onPress={() => setReply('')} />
        : <>
          <Button title="Cancel" accessibilityLabel="Cancel the reply" onPress={() => setReply(null)} />
          <Button title="Post reply" disabled={busy || !canPost(reply)} onPress={() => { void onReply(reply).then(ok => { if (ok) setReply(null); }); }} />
        </>}
      <Button title={thread.resolved === null ? 'Resolve' : 'Reopen'} accessibilityLabel={thread.resolved === null ? 'Resolve this thread' : 'Reopen this thread'} disabled={busy} onPress={() => onResolve(thread.resolved === null)} />
    </Row>
  </View>;
}
