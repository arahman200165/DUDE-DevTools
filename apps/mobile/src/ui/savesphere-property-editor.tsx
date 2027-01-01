import { useEffect, useState } from 'react';
import { View } from 'react-native';
import type { ItemPropertyValue, PropertyDefRecord } from '@dude-devtools/savesphere/structure';
import { DELETED_ITEM, commitValue, optionsOf, relationTargetOf, toggleEntry, type EditorKind } from '../savesphere/structure-ui/property-model';
import { errorText } from '../savesphere/structure-ui/errors';
import { useStructure } from '../savesphere/structure-ui/use-structure';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label } from './primitives';
import { Row, StatusLine, useAction } from './structure-parts';

/**
 * One property editor (32-SS5, Milestone 1021; PD-244): the input for the kind's editor, validated through the portable validator before anything is written. Shared by the item panel and the view cells, so a cell
 * edit is the same write. `onCommit` writes through the structure port and rejects with a `StructureUiError`; its sentence is shown here. A formula and a rollup have no editor; a relation picks from this device's items.
 */
export function PropertyEditor({ def, editor, value, draft, itemId, onCommit, onDone }: {
  readonly def: Pick<PropertyDefRecord, 'id' | 'name' | 'kind' | 'config'>;
  readonly editor: EditorKind;
  readonly value: ItemPropertyValue | null;
  readonly draft: string;
  /** The item being edited: never offered as its own relation. */
  readonly itemId?: string;
  readonly onCommit: (value: ItemPropertyValue | null) => Promise<void>;
  readonly onDone?: () => void;
}) {
  const { theme } = useWorkbench();
  const [text, setText] = useState(draft);
  const [problem, setProblem] = useState<string | null>(null);
  const action = useAction();
  useEffect(() => { setText(draft); setProblem(null); }, [draft, def.id]);

  const save = (input: unknown): void => {
    const checked = commitValue(def, input);
    if (!checked.ok) { setProblem(checked.message); return; }
    setProblem(null);
    void action.run(async () => { await onCommit(checked.value); if (editor !== 'relation') onDone?.(); });
  };
  const error = problem ?? action.error;

  if (editor === 'relation') {
    return <RelationPicker def={def} value={value} itemId={itemId} busy={action.busy} onChange={save} error={error} onDone={onDone} />;
  }
  if (editor === 'checkbox') {
    return <View style={{ gap: theme.metrics.spaceMicro }}>
      <Button title={value === true ? 'Checked' : 'Not checked'} accessibilityLabel={`${def.name}, ${value === true ? 'checked' : 'not checked'}`} hint="Toggle" selected={value === true} disabled={action.busy} onPress={() => save(value !== true)} />
      <StatusLine error={error} />
    </View>;
  }
  if (editor === 'select' || editor === 'multi-select') {
    const options = optionsOf(def);
    const chosen = editor === 'select' ? (typeof value === 'string' ? [value] : []) : (Array.isArray(value) ? (value as string[]) : []);
    return <View style={{ gap: theme.metrics.spaceNormal }}>
      <Row>
        {options.map(option => <Button key={option.id} title={option.name} accessibilityLabel={`${def.name}: ${option.name}`} hint={editor === 'select' ? 'Choose' : 'Toggle'} selected={chosen.includes(option.id)} disabled={action.busy}
          onPress={() => save(editor === 'select' ? (chosen.includes(option.id) ? null : option.id) : toggleEntry(value, option.id))} />)}
        {chosen.length > 0 && <Button title="Clear" accessibilityLabel={`Clear ${def.name}`} disabled={action.busy} onPress={() => save(null)} />}
      </Row>
      {options.length === 0 && <Label muted>This property has no options yet. Add them on the Hub or the desktop app.</Label>}
      <StatusLine error={error} />
    </View>;
  }
  const keyboardType = editor === 'number' ? 'decimal-pad' : editor === 'url' ? 'url' : 'default';
  return <View style={{ gap: theme.metrics.spaceNormal }}>
    <Field label={def.name} value={text} onChangeText={setText} keyboardType={keyboardType} autoCapitalize="none" autoCorrect={editor === 'text'} multiline={editor === 'text'}
      placeholder={editor === 'date' ? (commitDateHint(def)) : undefined} />
    <Row>
      <Button title="Save" accessibilityLabel={`Save ${def.name}`} disabled={action.busy} onPress={() => save(text)} />
      <Button title="Clear" accessibilityLabel={`Clear ${def.name}`} disabled={action.busy || (value === null && text === '')} onPress={() => { setText(''); save(null); }} />
      {onDone !== undefined && <Button title="Cancel" accessibilityLabel={`Cancel editing ${def.name}`} onPress={onDone} />}
    </Row>
    <StatusLine error={error} />
  </View>;
}

/** The current targets, each removable, and this device's items of the target type to add. One press is one write. */
function RelationPicker({ def, value, itemId, busy, error, onChange, onDone }: {
  readonly def: Pick<PropertyDefRecord, 'name' | 'config'>; readonly value: ItemPropertyValue | null; readonly itemId?: string; readonly busy: boolean; readonly error: string | null;
  readonly onChange: (value: ItemPropertyValue | null) => void; readonly onDone?: () => void;
}) {
  const { theme } = useWorkbench();
  const { port, revision } = useStructure();
  const [query, setQuery] = useState('');
  const [titles, setTitles] = useState<ReadonlyMap<string, string | null>>(new Map());
  const [candidates, setCandidates] = useState<ReadonlyArray<{ readonly id: string; readonly title: string }> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const chosen = Array.isArray(value) ? (value as readonly string[]) : [];
  const key = chosen.join(' ');
  const target = relationTargetOf(def);

  useEffect(() => {
    let active = true;
    const ids = key === '' ? [] : key.split(' ');
    void (async () => {
      const found = new Map<string, string | null>();
      for (let at = 0; at < ids.length; at += 40) for (const [id, title] of await port.titlesOf(ids.slice(at, at + 40))) found.set(id, title);
      const offered = await port.relationCandidates(target, query, itemId === undefined ? ids : [...ids, itemId]);
      if (active) { setTitles(found); setCandidates(offered); setLoadError(null); }
    })().catch(issue => { if (active) setLoadError(errorText(issue)); });
    return () => { active = false; };
  }, [port, revision, target, query, key, itemId]);

  const name = (title: string | null | undefined): string => (title === null ? DELETED_ITEM : title === undefined || title.trim() === '' ? 'Untitled' : title);
  return <View style={{ gap: theme.metrics.spaceNormal }}>
    {chosen.map(id => <Button key={id} title={`Remove ${name(titles.get(id))}`} accessibilityLabel={`Remove ${name(titles.get(id))} from ${def.name}`} disabled={busy} onPress={() => onChange(toggleEntry(chosen, id))} />)}
    <Field label={`Find an item for ${def.name}`} value={query} onChangeText={setQuery} autoCorrect={false} autoCapitalize="none" />
    {candidates !== null && candidates.length === 0 && <Label muted>No matching item on this phone.</Label>}
    {candidates?.map(entry => <Button key={entry.id} title={`Add ${name(entry.title)}`} accessibilityLabel={`Add ${name(entry.title)} to ${def.name}`} disabled={busy} onPress={() => onChange(toggleEntry(chosen, entry.id))} />)}
    {onDone !== undefined && <Button title="Done" accessibilityLabel={`Done editing ${def.name}`} onPress={onDone} />}
    <StatusLine error={error ?? loadError} />
  </View>;
}

const commitDateHint = (def: Pick<PropertyDefRecord, 'config'>): string => ((def.config as unknown as { includeTime?: unknown }).includeTime === true ? 'YYYY-MM-DD HH:mm' : 'YYYY-MM-DD');
