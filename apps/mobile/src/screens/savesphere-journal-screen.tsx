import { useEffect, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { itemRoute } from '../savesphere/item-route';
import { deviceTimeZone, localToday } from '../savesphere/structure-ui/agenda-model';
import { errorText } from '../savesphere/structure-ui/errors';
import { WEEKDAY_HEADINGS, calendarView, entryFor, entryTitle, monthLabel, neighbour, openLabel, resolveTarget, shiftYearMonth, withPeriod, yearMonthOf, yearsAgoLabel } from '../savesphere/structure-ui/journal-model';
import type { CalendarCell, JournalEntryRef, JournalTarget, YearMonth } from '../savesphere/structure-ui/journal-model';
import { useStructure } from '../savesphere/structure-ui/use-structure';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Screen, Section } from '../ui/primitives';
import { Row, StatusLine, useAction } from '../ui/structure-parts';

/**
 * The journal on Android (32-SS5, Milestone 1021; PD-249): today's entry, previous and next, a month picker with a dot on every day or week that has an entry, and On this day. Opening an entry that is not on this phone
 * creates it here, with the id the Hub derives from the owner key (`not-synced` until the phone has synced once). Offline throughout; the entry's text opens in the note editor.
 */
export function SaveSphereJournalScreen({ periodParam, dateParam }: { readonly periodParam?: unknown; readonly dateParam?: unknown }) {
  const { theme } = useWorkbench();
  const router = useRouter();
  const { port, revision, ready } = useStructure();
  const tz = useMemo(deviceTimeZone, []);
  const today = localToday(new Date().toISOString(), tz);
  const routed = useMemo(() => resolveTarget(periodParam, dateParam, today), [periodParam, dateParam, today]);
  const [target, setTarget] = useState<JournalTarget>(routed ?? { period: 'day', date: today });
  const [month, setMonth] = useState<YearMonth>(() => yearMonthOf((routed ?? { date: today }).date));
  const [entries, setEntries] = useState<readonly JournalEntryRef[]>([]);
  const [onThisDay, setOnThisDay] = useState<ReadonlyArray<{ id: string; date: string; yearsAgo: number }>>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(routed === null ? 'That link is not a journal entry, so today is shown.' : null);
  const action = useAction();
  const calendar = useMemo(() => calendarView(month, entries, today, target), [month, entries, today, target]);

  useEffect(() => {
    let active = true;
    Promise.all([port.journalEntries(calendar.from, calendar.to), port.onThisDay(today)]).then(([found, past]) => {
      if (!active) return;
      setEntries(found); setOnThisDay(past); setLoadError(null);
    }).catch(issue => { if (active) setLoadError(errorText(issue)); });
    return () => { active = false; };
  }, [port, calendar.from, calendar.to, today, revision]);

  const choose = (next: JournalTarget | null): void => { if (next === null) return; setTarget(next); setMonth(yearMonthOf(next.date)); setMessage(null); };
  const existing = entryFor(entries, target);
  const open = (): void => { void action.run(async () => {
    if (existing !== null) { router.push(itemRoute('journal', existing.id)); return; }
    const opened = await port.openJournal(target.period, target.date);
    router.push(itemRoute('journal', opened.itemId));
  }); };
  const openOld = (id: string): void => router.push(itemRoute('journal', id));
  const shiftMonth = (delta: number): void => { const next = shiftYearMonth(month, delta); if (next !== null) setMonth(next); };

  if (!ready) return <Screen><Label muted>SaveSphere is not available on this device.</Label></Screen>;
  return <Screen>
    <View style={{ gap: theme.metrics.spaceNormal }}>
      <Label accessibilityRole="header" style={{ fontSize: theme.metrics.textUi + theme.metrics.spaceNormal, fontWeight: '700' }}>{entryTitle(target)}</Label>
      <Row>
        <Button testID="journal-prev" title="Previous" accessibilityLabel={`Previous ${target.period}`} onPress={() => choose(neighbour(target, -1))} />
        <Button testID="journal-today" title="Today" accessibilityLabel="Go to today" onPress={() => choose({ period: 'day', date: today })} />
        <Button testID="journal-next" title="Next" accessibilityLabel={`Next ${target.period}`} onPress={() => choose(neighbour(target, 1))} />
      </Row>
      <Row>
        <Button title="Day" selected={target.period === 'day'} onPress={() => choose(withPeriod(target, 'day'))} />
        <Button title="Week" selected={target.period === 'week'} onPress={() => choose(withPeriod(target, 'week'))} />
      </Row>
      <Button testID="journal-open" title={openLabel(target, existing !== null)} hint={existing === null ? 'Creates the entry on this phone' : 'Opens the entry'} disabled={action.busy} onPress={open} />
      <StatusLine error={action.error ?? loadError} message={message} />
    </View>
    <Section title="Month">
      <Row>
        <Button title="Earlier" accessibilityLabel="Previous month" disabled={shiftYearMonth(month, -1) === null} onPress={() => shiftMonth(-1)} />
        <Label accessibilityRole="header" accessibilityLiveRegion="polite" style={{ fontWeight: '600' }}>{monthLabel(month)}</Label>
        <Button title="Later" accessibilityLabel="Next month" disabled={shiftYearMonth(month, 1) === null} onPress={() => shiftMonth(1)} />
      </Row>
      <View accessibilityLabel={`Calendar, ${calendar.title}`} style={{ gap: theme.metrics.spaceMicro }}>
        <View style={{ flexDirection: 'row' }}>
          <View style={{ flex: 1 }} />
          {WEEKDAY_HEADINGS.map(name => <Label key={name} muted style={{ flex: 1, textAlign: 'center', fontSize: theme.metrics.textUiSm }}>{name}</Label>)}
        </View>
        {calendar.weeks.map(week => <View key={week.weekStart} style={{ flexDirection: 'row' }}>
          <DayButton flex={1} label={week.weekLabel} text={week.hasWeekEntry ? 'W•' : 'W'} selected={week.selected} muted={false} today={false} onPress={() => choose({ period: 'week', date: week.weekStart })} />
          {week.days.map(cell => <Day key={cell.date} cell={cell} onPress={() => choose({ period: 'day', date: cell.date })} />)}
        </View>)}
      </View>
      <Label muted style={{ fontSize: theme.metrics.textUiSm }}>A dot marks a day or week that has an entry.</Label>
    </Section>
    <Section title="On this day">
      {onThisDay.length === 0 && <Label muted>No entries from earlier years on this day.</Label>}
      {onThisDay.map(entry => <Button key={entry.id} title={`${yearsAgoLabel(entry.yearsAgo)} · ${entry.date}`} accessibilityLabel={`Open the entry from ${yearsAgoLabel(entry.yearsAgo)}, ${entry.date}`} onPress={() => openOld(entry.id)} />)}
    </Section>
  </Screen>;
}

function Day({ cell, onPress }: { readonly cell: CalendarCell; readonly onPress: () => void }) {
  return <DayButton flex={1} label={cell.label} text={`${cell.day}${cell.hasEntry ? '•' : ''}`} selected={cell.selected} muted={!cell.inMonth} today={cell.isToday} onPress={onPress} />;
}

function DayButton({ flex, label, text, selected, muted, today, onPress }: { readonly flex: number; readonly label: string; readonly text: string; readonly selected: boolean; readonly muted: boolean; readonly today: boolean; readonly onPress: () => void }) {
  const { theme } = useWorkbench();
  const [focused, setFocused] = useState(false);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }} onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} style={{
    flex, minHeight: theme.metrics.touchMin, alignItems: 'center', justifyContent: 'center', borderRadius: theme.metrics.radius,
    borderWidth: focused ? theme.metrics.focusWidth : today ? 2 : 1, borderColor: focused || today || selected ? theme.colors.accent : theme.colors.border, backgroundColor: selected ? theme.colors.accent : theme.colors.panel,
  }}><Text allowFontScaling style={{ color: selected ? theme.colors.onAccent : muted ? theme.colors.textMuted : theme.colors.text, fontSize: theme.metrics.textUiSm, fontWeight: today || selected ? '700' : '400' }}>{text}</Text></Pressable>;
}
