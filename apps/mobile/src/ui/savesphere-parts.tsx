import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { MarkChip } from '../savesphere/sharing-ui/marks-model';
import type { NativeTheme } from '@dude-devtools/domain/core/appearance/native-theme';
import type { ItemRowModel, SaveChip } from '../savesphere/item-model';
import type { ReplicaTone } from '../savesphere/replica-settings';
import type { SearchRowModel, TextSegment } from '../savesphere/search-model';
import { useWorkbench } from '../state/workbench-provider';
import type { VaultFieldView, VaultSummaryView } from '../savesphere/vault/model';
import { Button, Label } from './primitives';

/** Presentational pieces of the Android SaveSphere screens. Every state is a WORD first (PD-164); colour comes from theme status tokens and is never the only cue. */

const CHIP_STATUS = { ok: 'success', busy: 'busy', warn: 'warning', error: 'error' } as const;
export const toneColor = (theme: NativeTheme, tone: ReplicaTone | SaveChip['tone']): string =>
  tone === 'off' ? theme.colors.textMuted : theme.status[tone === 'ok' || tone === 'busy' || tone === 'warn' || tone === 'error' ? CHIP_STATUS[tone] : 'info'];

export function SaveStateChip({ chip }: { readonly chip: SaveChip }) {
  const { theme } = useWorkbench();
  const color = toneColor(theme, chip.tone);
  return <View accessible accessibilityLabel={chip.accessibilityLabel} style={{ alignSelf: 'flex-start', borderWidth: 1, borderColor: color, borderRadius: theme.metrics.radius, paddingHorizontal: theme.metrics.spaceNormal, paddingVertical: theme.metrics.spaceMicro }}>
    <Text allowFontScaling style={{ color, fontSize: theme.metrics.textUiSm, fontWeight: '600' }}>{chip.label}</Text>
  </View>;
}

export function Highlighted({ segments, style }: { readonly segments: readonly TextSegment[]; readonly style?: object }) {
  const { theme } = useWorkbench();
  return <Text allowFontScaling style={[{ color: theme.colors.text, fontSize: theme.metrics.textUi }, style]}>
    {segments.map((part, index) => <Text key={index} style={part.match ? { fontWeight: '700', textDecorationLine: 'underline', color: theme.colors.accent } : undefined}>{part.text}</Text>)}
  </Text>;
}

function useFocus() {
  const [focused, setFocused] = useState(false);
  return { focused, onFocus: () => setFocused(true), onBlur: () => setFocused(false) };
}

/** A tappable row of the list (and of a search result). 48 dp minimum, a spoken label with every flag. */
export function RowCard({ accessibilityLabel, onPress, children, testID }: { readonly accessibilityLabel: string; readonly onPress: () => void; readonly children: React.ReactNode; readonly testID?: string }) {
  const { theme } = useWorkbench();
  const { focused, onFocus, onBlur } = useFocus();
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityHint="Open item" onPress={onPress} onFocus={onFocus} onBlur={onBlur} style={({ pressed }) => ({
    minHeight: theme.metrics.touchMin, justifyContent: 'center', gap: theme.metrics.spaceMicro, paddingVertical: theme.metrics.spaceNormal, paddingHorizontal: theme.metrics.spaceNormal,
    borderBottomWidth: 1, borderBottomColor: theme.colors.border, borderWidth: focused ? theme.metrics.focusWidth : 0, borderColor: theme.colors.accent, backgroundColor: pressed ? theme.colors.panelElevated : theme.colors.bg,
  })}>{children}</Pressable>;
}

/** The share and guest marks of a row in words (Milestone 1083), for its text and its spoken label. */
const markWords = (marks: readonly MarkChip[] | undefined): string => (marks ?? []).map(mark => mark.label).join(' · ');

export function ItemRow({ row, reason, marks, onPress }: { readonly row: ItemRowModel; readonly reason?: string; readonly marks?: readonly MarkChip[]; readonly onPress: () => void }) {
  const { theme } = useWorkbench();
  const shared = markWords(marks);
  return <RowCard accessibilityLabel={[row.accessibilityLabel, reason, shared].filter(Boolean).join('. ')} onPress={onPress}>
    <Label style={{ fontWeight: '600' }} numberOfLines={2}>{row.title}</Label>
    <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{[row.typeLabel, ...row.flags, `updated ${row.updated}`].join(' · ')}</Label>
    {row.tags.length > 0 && <Label muted style={{ fontSize: theme.metrics.textUiSm }} numberOfLines={1}>{row.tags.map(tag => `#${tag}`).join(' ')}</Label>}
    {reason !== undefined && <Label style={{ fontSize: theme.metrics.textUiSm }}>{reason}</Label>}
    {shared !== '' && <Label style={{ fontSize: theme.metrics.textUiSm }}>{shared}</Label>}
    {row.chip !== null && <SaveStateChip chip={row.chip} />}
  </RowCard>;
}

export function SearchRow({ row, marks, onPress }: { readonly row: SearchRowModel; readonly marks?: readonly MarkChip[]; readonly onPress: () => void }) {
  const { theme } = useWorkbench();
  const shared = markWords(marks);
  return <RowCard accessibilityLabel={[row.accessibilityLabel, shared].filter(Boolean).join('. ')} onPress={onPress}>
    <Highlighted segments={row.title} style={{ fontWeight: '600' }} />
    {row.where !== null && <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{row.where}</Label>}
    {row.snippet !== null && <Highlighted segments={row.snippet} style={{ color: theme.colors.textMuted, fontSize: theme.metrics.textUiSm }} />}
    <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{[row.typeLabel, ...row.flags].join(' · ')}</Label>
    {shared !== '' && <Label style={{ fontSize: theme.metrics.textUiSm }}>{shared}</Label>}
  </RowCard>;
}

/** A vault list row (Milestone 884): type and title only. A title is shown because the owner just unlocked; it is never in the replica or in any notification. */
export function VaultRow({ row, onPress }: { readonly row: VaultSummaryView; readonly onPress: () => void }) {
  const { theme } = useWorkbench();
  return <RowCard testID={`vault-item-${row.type}`} accessibilityLabel={row.accessibilityLabel} onPress={onPress}>
    <Label style={{ fontWeight: '600' }} numberOfLines={2}>{row.title}</Label>
    <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{[row.typeLabel, row.trashed ? 'In trash' : null, `updated ${row.updatedAt.slice(0, 10)}`].filter(Boolean).join(' · ')}</Label>
  </RowCard>;
}

/** The one status line of the vault screens: a refusal is an alert in the error colour with a leading mark, anything else a polite live announcement. Never a value or a title. */
export function VaultStatusLine({ notice, announcement }: { readonly notice: string | null; readonly announcement: string }) {
  const { theme } = useWorkbench();
  if (notice !== null) return <Label testID="vault-notice" accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ color: theme.status.error }}>! {notice}</Label>;
  return <Label testID="vault-announcement" muted accessibilityLiveRegion="polite">{announcement}</Label>;
}

/** One field of an open vault item. A hidden secret shows bullets (the controller never gave this component its plaintext); Reveal shows it for 30 seconds. */
export function VaultFieldRow({ field, onReveal, onHide, onCopy }: {
  readonly field: VaultFieldView; readonly onReveal: () => void; readonly onHide: () => void; readonly onCopy: () => void;
}) {
  const { theme } = useWorkbench();
  const hidden = field.secret && !field.revealed;
  const shown = field.empty ? 'Empty' : hidden ? '••••••••' : field.value ?? '';
  return <View style={{ gap: theme.metrics.spaceMicro }}>
    <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{field.label}</Label>
    <Label testID={`vault-field-${field.name}`} accessibilityLabel={hidden && !field.empty ? `${field.label}, hidden` : undefined} mono={field.secret} selectable={false}>{shown}</Label>
    {!field.empty && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.metrics.spaceNormal }}>
      {field.secret && (field.revealed
        ? <Button testID={`vault-hide-${field.name}`} title="Hide" accessibilityLabel={`Hide ${field.label}`} onPress={onHide} />
        : <Button testID={`vault-reveal-${field.name}`} title="Reveal" accessibilityLabel={`Reveal ${field.label} for 30 seconds`} onPress={onReveal} />)}
      <Button testID={`vault-copy-${field.name}`} title="Copy" accessibilityLabel={`Copy ${field.label}`} hint="Clears the clipboard after 30 seconds" onPress={onCopy} />
    </View>}
  </View>;
}
