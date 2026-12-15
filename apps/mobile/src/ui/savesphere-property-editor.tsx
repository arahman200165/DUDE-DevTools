import { useEffect, useState } from 'react';
import { View } from 'react-native';
import type { ItemPropertyValue, PropertyDefRecord } from '@dude-devtools/savesphere/structure';
import { commitValue, optionsOf, toggleEntry, type EditorKind } from '../savesphere/structure-ui/property-model';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label } from './primitives';
import { Row, StatusLine, useAction } from './structure-parts';

/**
 * One property editor (32-SS5, Milestone 1021; PD-244): the input for the kind's editor, validated through the portable validator before anything is written. Shared by the item panel and the view cells, so a cell
 * edit is the same write. `onCommit` writes through the structure port and rejects with a `StructureUiError`; its sentence is shown here. A formula, a rollup and a relation have no editor.
 */
export function PropertyEditor({ def, editor, value, draft, onCommit, onDone }: {
  readonly def: Pick<PropertyDefRecord, 'id' | 'name' | 'kind' | 'config'>;
  readonly editor: EditorKind;
  readonly value: ItemPropertyValue | null;
  readonly draft: string;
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
    void action.run(async () => { await onCommit(checked.value); onDone?.(); });
  };
  const error = problem ?? action.error;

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

const commitDateHint = (def: Pick<PropertyDefRecord, 'config'>): string => ((def.config as unknown as { includeTime?: unknown }).includeTime === true ? 'YYYY-MM-DD HH:mm' : 'YYYY-MM-DD');
