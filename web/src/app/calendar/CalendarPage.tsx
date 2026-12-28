// The Calendar page (boards 11 and 11b): the header ("October 2026", ‹ Today ›, Month | Week,
// search, New C), the month grid and the right pane. The selected day and item ride in the address
// (/calendar/2026-10-17, /calendar/item/3?at=…). A selected item turns solid and its day is
// selected. Keys: ← → or P N page by month, T today, C new event, D new task, E edit, Delete,
// ⌘C copy, ⌘V paste, ⌘Z undo, Esc closes the topmost thing (the "+N" popover, the editor, the selection).
// Boards 13, 14, 15, 15b and 19b: the editor in the right pane (also at /calendar/new, the proposal
// card's More options), dragging items to other days with the recurring scope asked on the drop,
// Clone, Copy and Paste, Colour, Delete, multi-select (⌘, Ctrl or ⇧ click), and every change shown
// where it lands (a new one too, at once). A pending change shows at .5 with a spinner. A failed one
// shows in place with a card that says why, with Try again and Move back.
// The header's search button or ⌘F turns the header into Search, as mail's does. The results
// take the day's agenda's place in the right pane while the grid stays. A click on a result, or
// J / K to it, selects it as a click on the grid does. ↓ or Enter in the field goes to the first. E
// hands it to the editor, and the results come back after Create or Cancel. Esc closes the floating
// detail, then the search. In the field, a card ⌘F put away comes back as the search closes. Emptying the query keeps the search open.
// After Month | Week, the Calendars menu (CalendarFilter.tsx), lit while any calendar is hidden.
// Month | Week, M and W, and the week view (WeekGrid), whose arrows page a week. A range dragged
// there opens the editor on it. A move or resize is sent as a drop is, with the recurring scope
// asked first. The view rides in the address (?view=week).
import {EVENT_COLOR_ID_COLOURS, setCalendar} from '@setpoint/shared';
import {useLitSet} from './sets.ts';
import type {CalendarColour, CalendarOut, CalendarSearchResultOut, CommandOut, ItemChanges, ItemCreateInput, ItemOut, ItemsOut, RecurringScope, Settings, SubtaskOut, WeatherDayOut} from '@setpoint/shared';
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useFresh, useKept} from '../keptPlace.ts';
import type {DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent} from 'react';
import {serverNow, timeZone} from '../../api/auth.ts';
import {ApiFailure, getJson, useResource} from '../../api/client.ts';
import {CALENDARS_PATH, completeItem, SETTINGS_PATH, createItems, createSubtask, deleteItem, itemPath, monthItemsPath, monthWeatherPath, moveBack, reorderSubtasks, retryChange, untilSettled, updateItem} from '../../api/items.ts';
import {addMonths, dayTitle, FIRST_WEEK, hiddenOn, itemDays, itemKey, itemsByDay, listDays, monthOf, monthTopRow, timeRange, weekIndex} from '../../logic/calendar.ts';
import type {Rect} from '../../logic/calendar.ts';
import {addDays, localDate, monthName} from '../../logic/format.ts';
import {asRetried, checkWhileHeld, copyOf, dayOf, deletes, dropChange, isDoneOccurrence, movedItem, pasteOn, pendingItem, selectWith, undoOf, withCreating, withHeldDone} from '../../logic/manipulate.ts';
import type {Creating} from '../../logic/manipulate.ts';
import type {Deleting, HeldDone} from '../../logic/manipulate.ts';
import {DONE_HELD_MS} from '../../logic/today.ts';
import {useJustDone} from './done.ts';
import {openLink} from '../../logic/place.ts';
import {editedImport, eventDay, ICS_ACCEPT, ICS_MAX_BYTES, ICS_TOO_BIG, icsLanding, isIcsFile} from '../../logic/icsImport.ts';
import {readIcsFile} from '../../api/icsImport.ts';
import {routePath} from '../../logic/route.ts';
import type {CalendarMode, Route} from '../../logic/route.ts';
import {DEFAULT_SCOPE, moveLine, scopeChoices} from '../../logic/scope.ts';
import {tabTitle} from '../../logic/title.ts';
import {movedLine, resizedLine, visibleItems, weekMonth, weekStart, weekTitle} from '../../logic/week.ts';
import {glide, layout, motion} from '../../tokens.ts';
import {Icon} from '../../ui/Icon.tsx';
import {Segmented} from '../../ui/Segmented.tsx';
import {echoKey, isTyping, plainKey} from '../../ui/keys.ts';
import {useNow} from '../clock.ts';
import {openContextMenu} from '../ContextMenu.tsx';
import type {MenuAction} from '../ContextMenu.tsx';
import {currentRoute, navigate} from '../router.ts';
import {useCommands} from '../palette/commands.ts';
import {useCompact} from '../Phone.tsx';
import {SearchField} from '../search/Search.tsx';
import {useCalendarSearch} from '../search/state.ts';
import {dismissToast, failureLine, showToast, toastFailure} from '../toast.ts';
import {AnchoredCard} from './AnchoredCard.tsx';
import {CalendarFilter} from './CalendarFilter.tsx';
import {setTodoistShown, setVisible, showHidden, useShown} from './CalendarSidebar.tsx';
import './calendar.css';
import type {ChipLook} from './Chip.tsx';
import {DayPane, HealthLines} from './DayPane.tsx';
import {LoadFailed, useLoadFailed} from '../states/Loading.tsx';
import {ColourPanel, readOnlyReason} from './detail/DetailContent.tsx';
import type {DetailActions, DetailTarget} from './detail/FloatingDetail.tsx';
import {Editor} from './Editor.tsx';
import {ImportPane} from './ImportPane.tsx';
import {closeReview, handIcs, importFromEditor, openReview, useHandedIcs, useImportReview} from './importRun.ts';
import type {EditorOpen, KeptDraft, Slot} from './Editor.tsx';
import {FailedCard} from './FailedCard.tsx';
import {useFileDrop} from './FileDrop.tsx';
import {expectLanding} from './landing.ts';
import {MonthGrid} from './MonthGrid.tsx';
import {ScopePrompt} from './ScopePrompt.tsx';
import {SearchPane} from './SearchPane.tsx';
import {rememberMode} from './mode.ts';
import {knownDay, moveAnchor, pulseToday, rememberDay, revealDay, scrollToMonth, setAnchor, setSearchMatches, setSelectedDay, setShownMonth, showWeek, useCalendarView} from './view.ts';
import {WeekGrid} from './WeekGrid.tsx';
import {failureText, refusalWords} from '../../logic/providerWords.ts';
import {checkInRow} from '../alfred/CheckInSheet.tsx';

type CalendarRoute = Extract<Route, {page: 'calendar'}>;

/** The page's address, whichever view: the editor keeps to the address it opened on across Month | Week. */
const addressOf = (route: CalendarRoute) => routePath({...route, view: undefined});

/**
 * The key the grid draws solid: when the selection moves from
 * one item to another, the old one goes back to tinted at once and the new one turns solid 60 ms
 * into the glide.
 */
function useSolidKey(selectedKey: string | null, continues: string | null = null): string | null {
  const [solid, setSolid] = useState(selectedKey);
  const previous = useRef(selectedKey);
  useLayoutEffect(() => {
    const was = previous.current;
    previous.current = selectedKey;
    // An item that took its item's place (`continues`) is solid at once: nothing glides.
    if (was && selectedKey && was !== selectedKey && was !== continues) {
      setSolid(null);
      const timer = setTimeout(() => setSolid(selectedKey), glide.selectionSolidAtMs);
      return () => clearTimeout(timer);
    }
    setSolid(selectedKey);
  }, [selectedKey, continues]);
  return solid;
}

const EMPTY_ITEMS: ItemOut[] = [];

/** A deleted chip fades out (120 ms) and folds up (180 ms). One Undo restores unfolds (180 ms), then lands (420 ms). */
const FOLD_MS = motion.fast + motion.medium;
const RESTORE_MS = motion.medium + 420;

/**
 * Where the zoom between Month and Week centres: the middle of the selected
 * week's row in the month's section, as the month shows it (leaving) or will (arriving, its month's
 * first row at the top), or the section's middle when that row is out of view.
 */
function zoomRow(selectedDay: string, to: CalendarMode): number {
  const section = document.querySelector<HTMLElement>('[data-cal-section]');
  const height = section?.clientHeight ?? 0;
  const rows = weekIndex(selectedDay) - FIRST_WEEK;
  const scrolled = to === 'week' ? document.querySelector<HTMLElement>('.cal-scroll')?.scrollTop ?? 0 : monthTopRow(monthOf(selectedDay)) * layout.monthRow;
  const y = rows * layout.monthRow - scrolled + layout.weekdayRow + layout.monthRow / 2;
  return y > layout.weekdayRow && y < height ? y : height / 2;
}

/** The items of a few months around the one shown, each month its own cached resource. */
function useMonths(months: string[]): {items: ItemOut[]; weather: Map<string, WeatherDayOut>} {
  // Always four, so the hooks keep their order.
  const [a, b, c, d] = months as [string, string, string, string];
  const items = [useResource<ItemsOut>(monthItemsPath(a)).data, useResource<ItemsOut>(monthItemsPath(b)).data, useResource<ItemsOut>(monthItemsPath(c)).data, useResource<ItemsOut>(monthItemsPath(d)).data];
  const weather = [useResource<WeatherDayOut[]>(monthWeatherPath(a)).data, useResource<WeatherDayOut[]>(monthWeatherPath(b)).data, useResource<WeatherDayOut[]>(monthWeatherPath(c)).data, useResource<WeatherDayOut[]>(monthWeatherPath(d)).data];
  const [i0, i1, i2, i3] = items;
  const [w0, w1, w2, w3] = weather;
  return useMemo(() => ({
    items: [i0, i1, i2, i3].flatMap(month => month?.items ?? EMPTY_ITEMS),
    weather: new Map([w0, w1, w2, w3].flatMap(month => month ?? []).map(day => [day.date, day])),
  }), [i0, i1, i2, i3, w0, w1, w2, w3]);
}

/** A change on its way, as the grid draws it until the server's answer is in. */
const sending = (item: ItemOut): ItemOut => ({
  ...item,
  command: {id: 0, target: 'item', target_id: item.id, kind: 'item_update', state: 'pending', provider: null, provider_message: null, retry: null, can_retry: false, can_move_back: false,
    previous: null, created_at: new Date().toISOString(), settled_at: null} satisfies CommandOut,
});

/** A question about a recurring event's occurrences, anchored to it on the grid. */
type Ask =
  // `line`: what the toast says once it's moved.
  | {kind: 'move'; item: ItemOut; from: string; to: string; changes: ItemChanges; scope: RecurringScope; line: string}
  | {kind: 'resize'; item: ItemOut; from: string; to: string; changes: ItemChanges; scope: RecurringScope}
  | {kind: 'delete'; item: ItemOut; from: string; scope: RecurringScope}
  | {kind: 'colour'; item: ItemOut; from: string; colour: CalendarColour | null; scope: RecurringScope};

/**
 * Deletes waiting out their Undo toast before they're sent, kept here so leaving Calendar
 * neither loses nor shows them again. One still waiting as the page goes away is sent then, kept
 * alive past it.
 */
const heldDeletes = new Map<Deleting, (keepalive?: boolean) => void>();
window.addEventListener('pagehide', () => [...heldDeletes.values()].forEach(send => send(true)));

type EditorState = EditorOpen & {handed: boolean; seq: number; at: string; place?: {day: string}};

// A started editor kept while the user is on another page, with its draft, brought back on their return:
// only Create, Save, Cancel or Esc end a draft.
let keptEditor: EditorState | null = null;

export function CalendarPage({route}: {route: CalendarRoute}) {
  const now = useNow();
  const zone = timeZone();
  const today = localDate(now, zone);
  const view = useCalendarView();
  const calendarsLoad = {path: CALENDARS_PATH, ...useResource<CalendarOut[]>(CALENDARS_PATH)};
  // Settings' task time, which a copied task's reminders count from.
  const {data: settings} = useResource<Settings>(SETTINGS_PATH);
  // Every calendar, for leaving out the items of those not shown. And the ones listed in Settings ›
  // Calendar, the only ones the page offers (its toggles, pickers, Show all).
  const allCalendars = calendarsLoad.data;
  const calendars = useMemo(() => allCalendars?.filter(calendar => calendar.listed), [allCalendars]);
  // What the Calendars menu shows: the calendars, and Todoist's projects.
  const shownBy = useShown();
  const projects = shownBy.projects;
  // The compact tier: the grid takes the width, and the right pane lies over it while it holds the
  // editor or search. The day's pane isn't drawn.
  const compact = useCompact();
  // ⌘K shows or hides each calendar, as the header's Calendars menu does.
  // The file picker Import .ics… opens (the header's button and ⌘K).
  const icsInput = useRef<HTMLInputElement>(null);
  useCommands(() => ({commands: [
    // An .ics file's events into a Google calendar, reviewed first.
    {id: 'import-ics', section: 'more' as const, label: 'Import .ics…', icon: 'download' as const, keywords: 'ics ical import file calendar events', run: () => icsInput.current?.click()},
    // Todoist's shows or hides every project, as its row's checkbox does: shown while any project is.
    ...(calendars ?? []).map(calendar => {
      const visible = calendar.provider === 'todoist' && projects ? calendar.visible && projects.some(project => project.visible) : calendar.visible;
      return {
        id: `calendar-${calendar.id}`, section: 'more' as const, label: `${visible ? 'Hide' : 'Show'} ${calendar.name}`, icon: visible ? 'visibility_off' as const : 'visibility' as const,
        keywords: 'calendar calendars filter toggle',
        run: () => void (calendar.provider === 'todoist' && projects ? setTodoistShown(projects, !visible) : setVisible(calendar, !visible)),
      };
    }),
  ]}));
  const selectedKey = route.item ? itemKey(route.item, route.at) : null;
  // A single event or a task's address has only its id: its day comes from the grid, else from it.
  const known = selectedKey ? knownDay(selectedKey) : null;
  const {data: detail} = useResource<ItemOut>(route.item && !route.at && !known ? itemPath(route.item) : null);
  const itemDay = route.item
    ? known ?? (route.at ? localDate(route.at, zone) : detail?.id === route.item ? itemDays(detail, zone)[0] ?? null : null)
    : null;
  const selectedDay = route.date ?? itemDay ?? today;
  const mode: CalendarMode = route.view === 'week' ? 'week' : 'month';
  const week = view.week ?? weekStart(selectedDay);
  const shown = mode === 'week' ? weekMonth(week) : view.shown ?? monthOf(selectedDay);
  useEffect(() => rememberMode(mode), [mode]);
  // The dates in view, for a question to Alfred from ⌘K: the week, or the month.
  useCommands(() => ({commands: [], dates: mode === 'week' ? {from: week, to: addDays(week, 6)} : {from: `${shown}-01`, to: addDays(`${addMonths(shown, 1)}-01`, -1)}}));
  const [popover, setPopover] = useState<string | null>(null);
  // The editor, and the address it opened on: its draft's day is the selected day until the user picks another (choice 14).
  const [editor, setEditor] = useState<EditorState | null>(() => (keptEditor ? {...keptEditor, at: addressOf(route)} : null));
  // Whether its draft holds anything: E or New doesn't replace one that does.
  const [editorDirty, setEditorDirty] = useState(() => keptEditor !== null);
  // The open editor's draft as it stands, and whether to keep it if the page is left.
  const editorDraft = useRef<KeptDraft | null>(null);
  const keepOnLeave = useRef<EditorState | null>(null);
  useEffect(() => {
    keepOnLeave.current = editor && editorDirty ? editor : null;
  }, [editor, editorDirty]);
  useEffect(() => {
    keptEditor = null;
    return () => {
      keptEditor = keepOnLeave.current && editorDraft.current ? {...keepOnLeave.current, kept: editorDraft.current} : null;
    };
  }, []);
  const keepDraft = useCallback((kept: KeptDraft) => {
    editorDraft.current = kept;
  }, []);
  // Editors are numbered from the one brought back, so a new one never shares its key.
  const editorSeq = useRef(keptEditor?.seq ?? 0);
  const [selection, setSelection] = useState<string[]>([]);
  // The item last clicked in the right pane, whose floating detail sits beside its row.
  const [pickedInPane, setPickedInPane] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [sendingNow, setSending] = useState<Map<string, ItemOut>>(new Map());
  // Repeating tasks completed here, held on their day while the completion moment plays (withHeldDone).
  const [held, setHeld] = useState<readonly HeldDone[]>([]);
  // The done occurrences that took a held task's place, each with its task's key: the card and the selection stay as they are.
  // The holds still standing, by their task's key: a hold ends once, at its moment's end or at Undo.
  const holds = useRef(new Map<string, {task: ItemOut; doneId: number | null}>());
  const [continued, setContinued] = useState<ReadonlyMap<string, string>>(new Map());
  // New items drawn the moment they're asked for, until the server's own are in (withCreating).
  const [creating, setCreating] = useState<Creating[]>([]);
  // Deletes asked for here, off the grid until the provider confirms (or back, failed, if it refuses).
  // `sent` once the server has it, when the item's own pending delete keeps it off.
  const [deleting, setDeleting] = useState<(Deleting & {sent: boolean})[]>([]);
  // Items folding away as they're deleted here, and coming back as Undo restores them.
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
  const [restoring, setRestoring] = useState<ReadonlySet<string>>(new Set());
  const forAWhile = (set: typeof setRemoving, keys: string[], ms: number) => {
    set(current => new Set([...current, ...keys]));
    window.setTimeout(() => set(current => new Set([...current].filter(key => !keys.includes(key)))), ms);
  };
  const newIds = useRef(0);
  // Failed changes Try again was asked of, with when each had failed: pending until the server lists them otherwise.
  const [retried, setRetried] = useState<ReadonlyMap<number, string | null>>(new Map());
  // ⌘Z: what puts back each change made here, newest last.
  const undos = useRef<(() => void)[]>([]);
  const [dismissed, setDismissed] = useState<Set<number>>(new Set());
  const [preview, setPreview] = useState<{item: ItemOut | null; day: string | null}>({item: null, day: null});
  const clipboard = useRef<ItemOut[]>([]);
  const [searching, setSearching] = useKept('searching', false);
  // A search kept from before comes back without taking focus, until it's left.
  const [keptSearch, setKeptSearch] = useState(searching);
  if (keptSearch && !searching) setKeptSearch(false);
  const search = useCalendarSearch();
  // In the compact tier the day's pane is brought over the grid by its header button, and closed on
  // every load. The editor and search take its place as they take each other's.
  const [dayPane, setDayPane] = useState(false);
  // An .ics file under review (two or more events), kept while a run goes on elsewhere.
  const review = useImportReview();

  const {items, weather} = useMonths([addMonths(shown, -1), shown, addMonths(shown, 1), addMonths(shown, 2)]);
  const calendarsById = useMemo(() => new Map((calendars ?? []).map(calendar => [calendar.id, calendar])), [calendars]);
  // The Google calendars an import can go into: not one the user can only read.
  const lit = useLitSet();
  const googleCalendars = useMemo(() => (calendars ?? []).filter(calendar => calendar.provider === 'google' && calendar.writable), [calendars]);

  // Items as they show: changes on their way where they're going, deletes on their way gone.
  const present = useCallback((list: ItemOut[]) => withHeldDone(list, held).flatMap(item => {
    let shown = asRetried(sendingNow.get(item.key) ?? item, retried);
    // A subtask deleted from its checklist leaves it the same way.
    const kept = shown.subtasks.filter(subtask => ![...heldDeletes.keys()].some(entry => entry.id === subtask.id)
      && !deleting.some(entry => entry.id === subtask.id && (!entry.sent || (subtask.command?.kind === 'item_delete' && subtask.command.state === 'pending'))));
    if (kept.length !== shown.subtasks.length) shown = {...shown, subtasks: kept};
    const waiting = shown.command?.kind === 'item_delete' && shown.command.state === 'pending';
    // Deleted here, it folds away first.
    if ([...heldDeletes.keys()].some(entry => deletes(entry, shown))) return removing.has(shown.key) ? [shown] : [];
    return deleting.some(entry => deletes(entry, shown) && (!entry.sent || waiting)) ? [] : [shown];
  }), [sendingNow, held, deleting, retried, removing]);

  // What the grid draws: the items as they show, new items on their way, a drop waiting on its scope
  // at its new day (its origin a faded ghost), and the editor's draft as a ghost.
  const drawn = useMemo(() => {
    const list = present(withCreating(items, creating));
    if (ask?.kind === 'move' || ask?.kind === 'resize') list.push({...movedItem(ask.item, ask.changes), id: -ask.item.id, key: `moving:${ask.item.key}`});
    return preview.item ? [...list, preview.item] : list;
  }, [items, present, creating, ask, preview.item]);
  // A task ticked off sinks below the day's open items once its done moment has played.
  const playing = useJustDone(useMemo(() => drawn.filter(item => item.kind === 'task'), [drawn]));
  const byDay = useMemo(() => itemsByDay(drawn, shownBy, zone, playing), [drawn, shownBy, zone, playing]);
  const looks = useMemo(() => {
    const map = new Map<string, ChipLook>(preview.item ? [[preview.item.key, 'ghost']] : []);
    if (ask?.kind === 'move' || ask?.kind === 'resize') map.set(ask.item.key, 'faded');
    for (const key of removing) map.set(key, 'removing');
    for (const key of restoring) map.set(key, 'restoring');
    return map;
  }, [preview.item, ask, removing, restoring]);

  // The editor's draft's day is the selected day while it's open (board 13).
  const paneDay = (editor && addressOf(route) === editor.at && preview.day) || selectedDay;
  // The pane reads the selected day's month itself, so a day far from the grid's still shows.
  const dayMonthLoad = {path: monthItemsPath(monthOf(selectedDay)), ...useResource<ItemsOut>(monthItemsPath(monthOf(selectedDay)))};
  const dayMonth = dayMonthLoad.data;
  // The day's items or the calendars couldn't load: the pane says so where its agenda would be.
  const dayFailed = useLoadFailed([dayMonthLoad, calendarsLoad]);
  const {data: dayWeather} = useResource<WeatherDayOut[]>(monthWeatherPath(monthOf(selectedDay)));
  const paneItems = useMemo(() => itemsByDay(present(dayMonth?.items ?? EMPTY_ITEMS), shownBy, zone, playing, listDays).get(selectedDay) ?? EMPTY_ITEMS, [dayMonth, present, shownBy, zone, selectedDay, playing]);
  // What the calendars and projects toggled off hide on that day, so its pane doesn't call it free.
  const paneHidden = useMemo(() => hiddenOn(selectedDay, present(dayMonth?.items ?? EMPTY_ITEMS), shownBy, zone), [dayMonth, present, shownBy, zone, selectedDay]);

  const continues = useMemo(() => (selectedKey ? continued.get(selectedKey) ?? null : null), [selectedKey, continued]);
  const solidKey = useSolidKey(selectedKey, continues);
  const selectedItem = useMemo(() => (selectedKey ? drawn.find(item => item.key === selectedKey) ?? paneItems.find(item => item.key === selectedKey) ?? null : null),
    [drawn, paneItems, selectedKey]);
  const selected = useMemo(() => {
    const keys = new Set(selection.length ? selection : solidKey ? [solidKey] : []);
    if (ask?.kind === 'move' || ask?.kind === 'resize') keys.add(`moving:${ask.item.key}`);
    return keys;
  }, [selection, solidKey, ask]);
  const selectedItems = useMemo(() => (selection.length ? drawn.filter(item => selection.includes(item.key)) : selectedItem ? [selectedItem] : []), [selection, drawn, selectedItem]);

  // A failed change shows its card: the selected item's, else the newest one on screen nobody closed.
  // While an import's review is open, its refused events have their Retry there.
  const failed = useMemo(() => {
    if (selectedItem?.command?.state === 'failed') return selectedItem;
    if (selectedItem || selection.length || ask || editor || review) return null;
    return drawn.filter(item => item.command?.state === 'failed' && !dismissed.has(item.command.id))
      .sort((a, b) => b.command!.created_at.localeCompare(a.command!.created_at))[0] ?? null;
  }, [selectedItem, selection.length, ask, editor, review, drawn, dismissed]);

  // The floating detail shows the one selected item while its chip is on the grid, the editor open
  // or not. Edit hands it to the pane's editor, and the card goes there.
  const handedKey = editor?.item?.key ?? null;
  const detailTarget = useMemo<DetailTarget | null>(() => (selectedItem && selectedItem.key !== handedKey && !ask && !selection.length && selectedItem.command?.state !== 'failed'
    ? {item: selectedItem, date: selectedDay, calendar: calendarsById.get(selectedItem.calendar_id), pane: pickedInPane === selectedItem.key, continues: continued.get(selectedItem.key)}
    : null), [selectedItem, handedKey, ask, selection.length, selectedDay, calendarsById, pickedInPane, continued]);

  useEffect(() => setSelectedDay(paneDay), [paneDay]);
  const title = mode === 'week' ? weekTitle(week) : monthName(`${shown}-01`);
  useEffect(() => {
    document.title = tabTitle({page: 'calendar', title});
  }, [title]);
  // The header's title swaps the way the grid went: a later month rises in,
  // an earlier one falls, a week slides as its days do. A switch of view or Search just shows.
  const titleKey = searching ? 'search' : `${mode}:${mode === 'week' ? week : shown}`;
  const [titleMove, setTitleMove] = useState<{key: string; dir: 'next' | 'prev' | undefined}>({key: titleKey, dir: undefined});
  if (titleMove.key !== titleKey) {
    const [was, is] = [titleMove.key.split(':'), titleKey.split(':')];
    setTitleMove({key: titleKey, dir: was[0] === is[0] && was.length === 2 ? (is[1]! > was[1]! ? 'next' : 'prev') : undefined});
  }
  // The mini-month follows the week shown.
  useEffect(() => {
    if (mode === 'week') setShownMonth(weekMonth(week));
  }, [mode, week]);
  // A day chosen elsewhere (the Today block, a link, Back) comes into view.
  useEffect(() => revealDay(selectedDay), [selectedDay]);
  // So does the open editor's draft day, wherever it came from (an email's More options, the line),
  // so its ghost is on screen.
  const draftDay = editor ? preview.day : null;
  useEffect(() => {
    if (draftDay) revealDay(draftDay);
  }, [draftDay]);

  // /calendar/new (the proposal card's More options, News's Add to calendar) opens the editor, from the
  // email or the Upcoming keynote when it names one.
  const compose = route.compose;
  useEffect(() => {
    if (!compose) return;
    editorSeq.current += 1;
    setEditor({kind: compose.kind, date: today, message: compose.message, upcoming: compose.upcoming ?? null, handed: false, seq: editorSeq.current, at: addressOf(route)});
    setEditorDirty(false);
    // Only when the address asks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compose?.kind, compose?.message, compose?.upcoming]);

  // /calendar/item/3/edit (the Today block's card's Edit) opens the editor on the item once it's
  // drawn, and the address drops its /edit. A task with no date (an Answer card's Edit) is on no
  // day, so it opens once it's read.
  const editing = route.edit ? selectedItem ?? (detail?.id === route.item && !itemDays(detail, zone).length ? detail : null) : null;
  useEffect(() => {
    if (!editing) return;
    const plain: CalendarRoute = {page: 'calendar', date: null, item: editing.id, at: editing.occurrence_start};
    navigate(plain, {replace: true});
    if (editing.read_only) return;
    editorSeq.current += 1;
    setEditor({kind: editing.kind, date: selectedDay, item: editing, handed: false, seq: editorSeq.current, at: addressOf(plain)});
    setEditorDirty(false);
    // Only when the address asks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.key]);

  const selectDay = useCallback((date: string) => {
    setSelection([]);
    navigate({page: 'calendar', date, item: null, at: null});
  }, []);
  // A click on a grid day selects it as usual and moves a new draft there (on the week's hours, to the
  // time clicked too). An edited item stays (choice 14).
  const clickDay = useCallback((date: string, at?: number) => {
    setEditor(open => (open && !open.item ? {...open, place: {day: date, ...(at === undefined ? {} : {at})}} : open));
    selectDay(date);
  }, [selectDay]);

  const selectItem = useCallback((item: ItemOut, date: string, rect: Rect | null, additive = false, pane = false) => {
    // A draft or a drop waiting on its scope isn't an item yet.
    if (item.id < 0) return;
    // A click on the item whose floating detail is open puts the card away, the item still selected
    // (as ⌘ alone does). The next click opens it again. The "+N" popover stays open while
    // its items are picked. What closes it is a click elsewhere (DayPopover), Esc or a change of view.
    if (!additive && detailTarget?.item.key === item.key) {
      setSelection([item.key]);
      return;
    }
    setPickedInPane(pane ? item.key : null);
    setAsk(null);
    if (additive) {
      const next = selectWith(selection.length ? selection : selectedKey ? [selectedKey] : [], item.key, true);
      if (next.length > 1) {
        setSelection(next);
        navigate({page: 'calendar', date, item: null, at: null});
        return;
      }
    }
    setSelection([]);
    rememberDay(item.key, date);
    setAnchor(rect ? {key: item.key, rect} : null);
    navigate({page: 'calendar', date: null, item: item.id, at: item.occurrence_start});
  }, [selection, selectedKey, detailTarget]);

  // Paging glides the month: pressed again mid-glide, it goes on from the
  // month it's gliding to, not the one passing by.
  const page = (delta: number) => {
    setPopover(null);
    if (mode === 'week') showWeek(addDays(week, 7 * delta), 'page');
    else scrollToMonth(addMonths(view.gliding ?? shown, delta), 'page');
  };
  // Today's disc swells as it lands: the month's once its glide is there, the
  // week's once its days are drawn.
  const goToday = () => {
    setPopover(null);
    navigate({page: 'calendar', date: null, item: null, at: null});
    if (mode === 'week') {
      revealDay(today);
      requestAnimationFrame(() => requestAnimationFrame(pulseToday));
    } else scrollToMonth(monthOf(today), 'today');
  };
  // A fresh start (2 on the Calendar) closes the popover, lets go of the selection (the search
  // leaves by itself) and glides to today, as Today does, unless today is showing already.
  useFresh(() => {
    setPopover(null);
    setSelection(now => (now.length ? [] : now));
    setPickedInPane(null);
    if (mode === 'week') {
      if (week !== weekStart(today)) revealDay(today);
    } else if ((view.gliding ?? shown) !== monthOf(today)) scrollToMonth(monthOf(today), 'today');
  });
  // Week is Month zoomed in on the selected week: it scales up into place from
  // that week's row, and Month settles back out around it.
  const [zoom, setZoom] = useState<{to: CalendarMode; y: number} | null>(null);
  /** Month | Week, M and W: Week opens on the selected day's week, Month on its month. */
  const switchMode = (next: CalendarMode) => {
    if (next === mode) return;
    setPopover(null);
    setZoom({to: next, y: zoomRow(selectedDay, next)});
    if (next === 'week') showWeek(weekStart(selectedDay), 'jump');
    else scrollToMonth(monthOf(selectedDay));
    navigate({...route, view: next});
  };
  const openEditor = (open: EditorOpen, handed = false, at = addressOf(route), keepPopover = false) => {
    // A draft with something in it leaves only by Create, Save, Cancel or Esc. New, C, D and E say so
    // and leave it be.
    if (editor && editorDirty) {
      showToast(editor.item ? 'Save or cancel your changes first' : 'Create or cancel the draft first');
      (document.querySelector<HTMLElement>('.editor .nl-input') ?? document.querySelector<HTMLElement>('.editor'))?.focus();
      return;
    }
    // Editing an item from the "+N" popover is still using it. A new event or task is done with it.
    if (!keepPopover) setPopover(null);
    setAsk(null);
    setDayPane(false);
    editorSeq.current += 1;
    setEditor({...open, handed, seq: editorSeq.current, at});
    setEditorDirty(false);
  };
  const newItem = (kind: 'event' | 'task') => openEditor({kind, date: selectedDay});
  // A day's + on the month: that day, selected, and a new event on it. A
  // right-click's New event here and New task here too, at a week slot's time.
  const newOn = (date: string, kind: 'event' | 'task' = 'event', slot?: Slot) => {
    const there: CalendarRoute = {page: 'calendar', date, item: null, at: null};
    // A started draft stays, as New says (openEditor), and so does the day.
    if (!(editor && editorDirty)) selectDay(date);
    openEditor({kind, date, ...(slot ? {slot} : {})}, false, addressOf(there));
  };
  // A range dragged on the week: a new event there, its line still to write.
  const createAt = (date: string, slot: Slot) => openEditor({kind: 'event', date, slot});
  const editItem = (item: ItemOut, handed = false) => openEditor({kind: item.kind, date: selectedDay, item}, handed, addressOf(route), true);
  const closeEditor = () => {
    setEditor(null);
    setEditorDirty(false);
    if (route.compose) navigate({page: 'calendar', date: null, item: null, at: null}, {replace: true});
  };
  // A file of one event opens in the editor as a filled-in draft on its day: picked or dropped
  // here, or an email's .ics from the reader's Add to calendar, handed over by importRun.ts.
  const handedIcs = useHandedIcs();
  useEffect(() => {
    if (!handedIcs) return;
    handIcs(null);
    closeReview();
    const date = eventDay(handedIcs, zone);
    // As openEditor does. Calendar's own picker has already kept a started draft (openIcs).
    editorSeq.current += 1;
    setEditor({kind: 'event', date, ics: handedIcs, handed: false, seq: editorSeq.current, at: addressOf({page: 'calendar', date, item: null, at: null})});
    setEditorDirty(false);
    setPopover(null);
    setAsk(null);
    setDayPane(false);
    // Only when an event is handed over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handedIcs]);

  /**
   * An .ics file picked (Import .ics… in the header or ⌘K) or dropped on the grid. It is read for
   * review, and nothing is sent. One event opens the editor as a filled-in draft, two or more the
   * review list in the right pane. A file that can't be read, or has nothing to import, says so in
   * the toast.
   */
  const pickIcs = () => icsInput.current?.click();
  const openIcs = (file: File) => {
    if (!isIcsFile(file)) {
      showToast(`${file.name} isn't an .ics calendar file`, null, 'failed');
      return;
    }
    if (file.size > ICS_MAX_BYTES) {
      showToast(ICS_TOO_BIG, null, 'failed');
      return;
    }
    if (editor && editorDirty) {
      openEditor({kind: 'event', date: selectedDay});
      return;
    }
    void readIcsFile(file).then(read => {
      const landing = icsLanding(read, zone);
      if (landing.kind === 'nothing') {
        showToast(landing.line);
        return;
      }
      if (landing.kind === 'draft') {
        selectDay(landing.date);
        handIcs(landing.event);
        return;
      }
      if (editor) closeEditor();
      setSearching(false);
      setDayPane(false);
      openReview(file.name, read);
    }, error => (error instanceof ApiFailure && error.code === 'invalid_input' ? showToast(error.message, null, 'failed') : showToast(failureLine(`Failed to read ${file.name}`, error), null, 'failed')));
  };
  // Only the grid takes a dropped file, and shows while one is over it (FileDrop.tsx).
  const fileDrop = useFileDrop(openIcs);
  // An item's own drag isn't a file's.
  const dragsFile = (event: ReactDragEvent) => [...event.dataTransfer.types].includes('Files');
  /**
   * Esc closes the topmost thing: the floating detail, the "+N" popover under it, a multi-selection (⌘ or Ctrl
   * alone turns the detail's item into one), then the editor (its draft goes), then the selection,
   * then a failed card. Also the editor's own Esc, which closes the editor before a "+N" popover
   * left open beside it.
   */
  const escape = (): boolean => {
    // A subtask opened from its task's card leaves the card open beside the editor. Esc closes
    // the editor first. Any other card goes first, as a draft stays until its own Esc (choice 14).
    if (editor?.item && editor.item.parent_id !== null && editor.item.parent_id === detailTarget?.item.id) closeEditor();
    else if (detailTarget) selectDay(selectedDay);
    else if (popover) setPopover(null);
    else if (selection.length) setSelection([]);
    else if (editor) closeEditor();
    else if (review) closeReview();
    else if (searching) closeSearch();
    else if (compact && dayPane) setDayPane(false);
    else if (route.item) selectDay(selectedDay);
    else if (failed) setDismissed(set => new Set(set).add(failed.command!.id));
    else return false;
    return true;
  };
  // A search with all its results shown dims the grid's other items. One with
  // more to load doesn't, so nothing it matches dims.
  const matchIds = searching && search.active && search.out && search.out.next_offset === null ? search.results.map(result => result.item.id).join(',') : null;
  useEffect(() => {
    setSearchMatches(matchIds === null ? null : new Set(matchIds ? matchIds.split(',').map(Number) : []));
    return () => setSearchMatches(null);
  }, [matchIds]);
  // Esc closes the search. An emptied query keeps it open.
  const closeSearch = () => {
    setSearching(false);
    search.clear();
  };
  /**
   * Esc in the search's field. ⌘F's ⌘ put an open card away: the search closes and the card is back,
   * for the next Esc to close. Otherwise the topmost thing closes.
   */
  const escapeSearch = () => {
    if (selectedItem && selection.length === 1 && selection[0] === selectedItem.key) {
      setSelection([]);
      closeSearch();
    } else escape();
  };
  /** A result: its day comes into view, it's selected, and the floating detail opens or glides to it. */
  const selectResult = (result: CalendarSearchResultOut, pane = false) => {
    selectItem(result.item, result.date, null, false, pane);
    requestAnimationFrame(() => document.querySelector(`.cal-search [data-key="${CSS.escape(result.item.key)}"]`)?.scrollIntoView({block: 'nearest'}));
  };
  const stepResult = (delta: 1 | -1) => {
    const {results} = search;
    const at = results.findIndex(result => result.item.key === selectedKey);
    const next = results[at < 0 ? (delta > 0 ? 0 : results.length - 1) : Math.min(results.length - 1, Math.max(0, at + delta))];
    if (next) selectResult(next);
  };

  const onPreview = useCallback((item: ItemOut | null, day: string | null) => {
    setPreview(current => (current.item === item || (!current.item && !item && current.day === day) ? current : {item, day}));
  }, []);

  // ---------- Changes ----------

  /**
   * Says what a change did, once the server has it, with an Undo that takes it back ("Moved Dentist to
   * Thu, Oct 8 · Undo"). ⌘Z runs the same Undo. Without one (a recurring event's
   * occurrences), the line alone.
   */
  const said = (text: string | null, undo: (() => void) | null) => {
    if (!undo) {
      if (text) showToast(text);
      return;
    }
    let toast = 0;
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      const at = undos.current.indexOf(once);
      if (at >= 0) undos.current.splice(at, 1);
      dismissToast(toast);
      undo();
    };
    undos.current.push(once);
    if (text) toast = showToast(text, {label: 'Undo', run: once});
  };

  /**
   * Shows `item` changed at once, sends the change, and lets the server's answer take over, saying
   * so when `line` is given. A change to a single item can be undone (the toast's Undo or ⌘Z). One to
   * a recurring event's occurrences can't, nor a repeat given to an all-day event.
   */
  const send = (item: ItemOut, changes: ItemChanges, scope: RecurringScope, what: string, line: string | null, undoing = false) => {
    const moved = movedItem(item, changes);
    setSending(map => new Map(map).set(item.key, sending(moved)));
    void updateItem(item.id, {changes, scope, occurrence_start: item.occurrence_start})
      .then(() => {
        if (undoing) return;
        const back = undoOf(item, changes);
        said(line, back && (() => send({...moved, occurrence_start: back.occurrence_start}, back.changes, back.scope, 'Failed to undo', null, true)));
      })
      .catch(toastFailure(what))
      .finally(() => setSending(map => {
        const next = new Map(map);
        next.delete(item.key);
        return next;
      }));
  };

  const onDrop = (item: ItemOut, from: string, to: string) => {
    const changes = dropChange(item, to, zone);
    if (!changes) return;
    const line = `Moved ${item.title} to ${dayTitle(to)}`;
    if (item.kind === 'event' && item.recurring) setAsk({kind: 'move', item, from, to, changes, scope: DEFAULT_SCOPE, line});
    else send(item, changes, 'this', 'Failed to move', line);
  };

  /** A block moved or resized on the week: sent as a drop is, a recurring event's scope asked first. */
  const onWeekChange = (item: ItemOut, changes: ItemChanges, from: string, to: string, kind: 'move' | 'resize') => {
    const recurring = item.kind === 'event' && item.recurring;
    if (kind === 'move') {
      const line = movedLine(item, changes, zone);
      if (recurring) setAsk({kind: 'move', item, from, to, changes, scope: DEFAULT_SCOPE, line});
      else send(item, changes, 'this', 'Failed to move', line);
      return;
    }
    if (recurring) setAsk({kind: 'resize', item, from, to, changes, scope: DEFAULT_SCOPE});
    else send(item, changes, 'this', 'Failed to change', resizedLine(item, changes, zone));
  };

  const remove = (targets: ItemOut[]) => {
    const [only] = targets;
    if (targets.length === 1 && only && only.kind === 'event' && only.recurring) {
      setAsk({kind: 'delete', item: only, from: dayOf(only, zone) ?? selectedDay, scope: DEFAULT_SCOPE});
      return;
    }
    setSelection([]);
    drop(targets.map(item => ({item, scope: 'this' as RecurringScope})));
  };

  /** Sends deletes, off the grid until the provider confirms. A refusal brings one back and says why. */
  const sendDeletes = (entries: (Deleting & {sent: boolean})[], keepalive = false) => {
    setDeleting(current => [...current, ...entries]);
    entries.forEach(entry => {
      void deleteItem(entry.id, {scope: entry.scope, occurrence_start: entry.occurrence_start}, {keepalive})
        .then(() => setDeleting(current => current.map(one => (one === entry ? {...one, sent: true} : one))))
        .catch(error => {
          setDeleting(current => current.filter(one => one !== entry));
          toastFailure('Failed to delete')(error);
        });
    });
  };

  /**
   * Takes the items off the grid at once and says so with Undo ("Deleted Dentist · Undo").
   * The delete is sent when that toast goes, however it goes but by its Undo (its time ended, swiped
   * away, or replaced). So Undo works for as long as it shows, and a refusal brings it back.
   * Undo, or ⌘Z meanwhile, keeps it and sends nothing.
   */
  const drop = (list: {item: Pick<ItemOut, 'id' | 'key' | 'occurrence_start' | 'title'>; scope: RecurringScope}[]) => {
    if (!list.length) return;
    const entries = list.map(({item, scope}) => ({id: item.id, scope, occurrence_start: item.occurrence_start, sent: false}));
    if (list.some(({item}) => item.key === selectedKey)) selectDay(selectedDay);
    // Still held: neither sent (the toast went, or the page did) nor kept by Undo.
    const held = () => entries.some(entry => heldDeletes.has(entry));
    const letGo = () => {
      entries.forEach(entry => heldDeletes.delete(entry));
      const at = undos.current.indexOf(undo);
      if (at >= 0) undos.current.splice(at, 1);
    };
    const send = (keepalive = false) => {
      if (!held()) return;
      letGo();
      sendDeletes(entries, keepalive);
    };
    const keys = list.map(({item}) => item.key);
    let toast = 0;
    const undo = () => {
      if (!held()) return;
      letGo();
      dismissToast(toast);
      // Back as it went, then its tint lands.
      forAWhile(setRestoring, keys, RESTORE_MS);
      setDeleting(current => [...current]);
    };
    entries.forEach(entry => heldDeletes.set(entry, send));
    undos.current.push(undo);
    // Off the grid now, folding away first: the held entries are read by `present`.
    forAWhile(setRemoving, keys, FOLD_MS);
    setDeleting(current => [...current]);
    toast = showToast(list.length === 1 ? `Deleted ${list[0]!.item.title}` : `Deleted ${list.length} items`, {label: 'Undo', run: undo}, undefined, () => send());
  };

  /** Try again on a failed change: pending at once, as every change shows. A refusal of the retry itself brings the failure back. */
  const retry = (item: ItemOut) => {
    const {id, settled_at: failedAt} = item.command!;
    setRetried(map => new Map(map).set(id, failedAt));
    return retryChange(id).catch(error => {
      setRetried(map => {
        const next = new Map(map);
        next.delete(id);
        return next;
      });
      toastFailure('Failed to try again')(error);
    });
  };

  const recolour = (item: ItemOut, colour: CalendarColour | null) => {
    if (item.recurring) setAsk({kind: 'colour', item, from: dayOf(item, zone) ?? selectedDay, colour, scope: DEFAULT_SCOPE});
    else send(item, {colour}, 'this', 'Failed to colour', `Changed the colour of ${item.title}`);
  };

  /** Draws the new items at once, pending, and creates them, saying so. Undo or ⌘Z deletes them again. */
  // `line` says what a clone or paste made. A create from the editor passes null and says nothing, as the
  // item on the grid is the answer, while ⌘Z still takes it back.
  const create = (inputs: ItemCreateInput[], what: string, line: ((drafts: ItemOut[]) => string) | null) => {
    const at = new Date().toISOString();
    const drafts = inputs.map(input => pendingItem(input, -++newIds.current, at));
    const asked: Creating = {drafts, listed: new Set(items.map(item => item.id))};
    // An answered create is kept, with what it made, while another still waits. A failed one goes.
    const settle = (made?: number[]) => setCreating(list => {
      const next = list.flatMap(one => (one !== asked ? [one] : made ? [{...one, made}] : []));
      return next.some(one => !one.made) ? next : [];
    });
    setCreating(list => [...list, asked]);
    void createItems(inputs)
      .then(commands => {
        settle(commands.map(command => command.target_id));
        // The server's own copies land as they're drawn settled.
        expectLanding(commands.map(command => command.target_id));
        // A task with no date isn't on the calendar, so there's no Undo, and a failure, with no
        // place to show in, comes as a toast.
        const undated = commands.filter((_, index) => inputs[index]!.kind === 'task' && !inputs[index]!.due_date);
        said(line?.(drafts) ?? null, undated.length ? null : () => {
          sendDeletes(commands.map(command => ({id: command.target_id, scope: 'this', occurrence_start: null, sent: false})));
        });
        undated.forEach(command => watchUndated(command, inputs[commands.indexOf(command)]!.title));
      }, error => {
        settle();
        toastFailure(what)(error);
      });
  };

  /** A task created with no date, until Todoist has it. Refused, the toast says why and offers Try again. */
  const watchUndated = (command: CommandOut, title: string) => {
    void untilSettled(command).then(settled => {
      if (settled.state !== 'failed') return;
      showToast(failureText(`Failed to create ${title}`, refusalWords('todoist', settled.provider_message, 'Todoist refused it.')), {
        label: 'Try again', run: () => void retryChange(settled.id).then(next => watchUndated(next, title), toastFailure('Failed to try again')),
      }, 'failed');
    }, () => {});
  };

  /** Copy and ⌘C say what they took: "Copied Dinner with Sam, ⌘V pastes on the selected day" ("Copied 3 items, …"). */
  const copy = (list: ItemOut[]) => {
    clipboard.current = list;
    showToast(`Copied ${list.length === 1 ? list[0]!.title : `${list.length} items`}, ⌘V pastes on the selected day`);
  };

  // ⌘V on the selected day. A right-click's Paste here on the day it was on.
  const paste = (day = selectedDay) => {
    if (!clipboard.current.length) return;
    const list = clipboard.current;
    create(pasteOn(list, day, zone, {now: serverNow(), taskTime: settings?.reminders.task_time ?? null}), 'Failed to paste', () => `Pasted ${list.length === 1 ? list[0]!.title : `${list.length} items`} on ${dayTitle(day)}`);
  };

  const answer = () => {
    if (!ask) return;
    setAsk(null);
    if (ask.kind === 'move') send(ask.item, ask.changes, ask.scope, 'Failed to move', ask.line);
    else if (ask.kind === 'resize') send(ask.item, ask.changes, ask.scope, 'Failed to change', resizedLine(ask.item, ask.changes, zone));
    else if (ask.kind === 'colour') send(ask.item, {colour: ask.colour}, ask.scope, 'Failed to colour', `Changed the colour of ${ask.item.title}`);
    else drop([{item: ask.item, scope: ask.scope}]);
  };

  const settleSubtask = (subtask: SubtaskOut, how: 'retry' | 'move-back') =>
    void (how === 'retry' ? retryChange : moveBack)(subtask.command!.id).catch(toastFailure(how === 'retry' ? 'Failed to try again' : 'Failed to undo'));
  const reorder = (task: ItemOut, ids: number[]) => reorderSubtasks(task.id, ids).catch(toastFailure('Failed to reorder'));
  // A subtask added from the checklist says nothing. Its row is the answer, as a create's is.
  const addSubtask = (task: ItemOut, title: string) =>
    createSubtask({kind: 'task', calendar_id: task.calendar_id, title, parent_id: task.id}).catch(toastFailure('Failed to add'));
  // A subtask from its checklist row in the editor, read as the item it is (an undated one is in no range).
  const openSubtask = (subtask: Pick<SubtaskOut, 'id' | 'title'>) =>
    void getJson<ItemOut>(itemPath(subtask.id)).then(item => openEditor({kind: 'task', date: item.due_date ?? selectedDay, item}, false, addressOf(route), true), toastFailure('Failed to open'));
  // Clone keeps the parent. The new subtask goes at the end of the same checklist.
  const cloneSubtask = (subtask: Pick<SubtaskOut, 'id' | 'title' | 'parent_id'>) =>
    void getJson<ItemOut>(itemPath(subtask.id))
      .then(item => createSubtask({...copyOf(item, 0, zone), parent_id: subtask.parent_id}))
      .then(command => said(`Cloned ${subtask.title}`, () => sendDeletes([{id: command.target_id, scope: 'this', occurrence_start: null, sent: false}])),
        toastFailure('Failed to clone'));

  const actions: DetailActions = {
    complete: task => complete(task),
    completeSubtask: subtask => completeSubtask(subtask),
    settleSubtask: (subtask, how) => settleSubtask(subtask, how),
    reorderSubtasks: (task, ids) => reorder(task, ids),
    addSubtask: (task, title) => addSubtask(task, title),
    openSubtask: subtask => openSubtask(subtask),
    subtaskMenu: (event, subtask) => checklistMenu(event, subtask),
    // A subtask's clone goes at the end of the same checklist.
    clone: item => (item.parent_id !== null ? cloneSubtask({...item, parent_id: item.parent_id}) : create([copyOf(item, 0, zone, {now: serverNow(), taskTime: settings?.reminders.task_time ?? null})], 'Failed to clone', () => `Cloned ${item.title}`)),
    copy: item => copy([item]),
    colour: recolour,
    remove: item => remove([item]),
  };

  // ---------- The right-click menu ----------

  /**
   * An item's actions, the floating detail's. Google's own kinds take none. While a change is on its
   * way, only Delete stays, as on its card: the server cancels that change and deletes instead. A
   * draft (its create not yet answered here) isn't an item yet and takes no menu.
   */
  const itemMenu = (item: ItemOut, date: string): MenuAction[] => {
    if (item.command?.state === 'failed') {
      return [
        {id: 'retry', label: 'Try again', icon: 'refresh', run: () => void retry(item)},
        {id: 'move-back', label: 'Move back', icon: 'undo', run: () => void moveBack(item.command!.id).catch(toastFailure('Failed to move it back'))},
      ];
    }
    // A dated subtask's chip or agenda row has its checklist row's menu.
    if (item.parent_id !== null && !item.read_only) {
      return subtaskMenu({...item, parent_id: item.parent_id}, () => complete(item), () => openEditor({kind: item.kind, date, item}, false, addressOf({page: 'calendar', date, item: null, at: null})), () => remove([item]));
    }
    const fixed = item.read_only || item.command !== null;
    // The event's link (one in its place, else the event's own URL), as the card's Open.
    const link = openLink(item);
    const calendar = calendarsById.get(item.calendar_id);
    const openIt = link ? [{id: 'open-link', label: `Open ${link.host}`, icon: 'open_in_new', hint: 'O', run: () => window.open(link.url, '_blank', 'noopener')} satisfies MenuAction] : [];
    // A read-only event leaves out what it can't do, saying why, and keeps its link.
    if (item.read_only) return [{id: 'read-only', label: readOnlyReason(calendar), icon: 'lock', note: true, run: () => {}}, ...openIt];
    return [
      ...(item.kind === 'task' ? [{id: 'complete', label: item.done ? 'Reopen' : 'Complete', icon: item.done ? 'undo' : 'task_alt', disabled: fixed || (item.done && !item.can_reopen), run: () => complete(item)} satisfies MenuAction] : []),
      // Edit opens the editor at once, the item's day selected, with no card to hand it over.
      ...(isDoneOccurrence(item) ? [] : [{id: 'edit', label: 'Edit', icon: 'edit', hint: 'E', disabled: fixed, run: () => openEditor({kind: item.kind, date, item}, false, addressOf({page: 'calendar', date, item: null, at: null}))} satisfies MenuAction]),
      ...openIt,
      ...checkInRow(item),
      {id: 'clone', group: 'copy', label: 'Clone', icon: 'control_point_duplicate', run: () => actions.clone!(item)},
      {id: 'copy', group: 'copy', label: 'Copy', icon: 'content_copy', hint: '⌘C', run: () => copy([item])},
      // Its colours right in the menu, one click.
      ...(item.kind === 'event' ? [{id: 'colour', group: 'colour', label: 'Colour', icon: 'contrast',
        run: () => {}, inline: close => <ColourPanel item={item} calendar={calendar} disabled={fixed} onPick={colour => {
          close();
          if (colour !== item.colour) recolour(item, colour);
        }} />} satisfies MenuAction] : []),
      ...(isDoneOccurrence(item) ? [] : [{id: 'delete', group: 'delete', label: 'Delete', icon: 'delete', hint: 'Del', danger: true, run: () => remove([item])} satisfies MenuAction]),
    ];
  };

  /**
   * A subtask's menu, the same wherever it's drawn: Complete or Reopen, Edit, Clone (into
   * the same checklist) and Delete. It has no Copy, whose paste would make a task of its own, and no Move
   * up or down, which its handle has. A refused one's Try again and Move back come first, as an item's do.
   * Delete stays while a change is on its way, as an item's does.
   */
  const subtaskMenu = (subtask: Pick<SubtaskOut, 'id' | 'title' | 'done' | 'command' | 'parent_id'>, completeIt: () => void, edit: () => void, deleteIt: () => void): MenuAction[] => {
    const fixed = subtask.command !== null;
    return [
      {id: 'complete', label: subtask.done ? 'Reopen' : 'Complete', icon: subtask.done ? 'undo' : 'task_alt', disabled: fixed, run: completeIt},
      {id: 'edit', label: 'Edit', icon: 'edit', hint: 'E', disabled: fixed, run: edit},
      {id: 'clone', group: 'copy', label: 'Clone', icon: 'control_point_duplicate', run: () => cloneSubtask(subtask)},
      {id: 'delete', group: 'delete', label: 'Delete', icon: 'delete', hint: 'Del', danger: true, run: deleteIt},
    ];
  };

  /** A checklist row's right-click: its subtask's menu, or a refused one's Try again and Move back. */
  const checklistMenu = (event: ReactMouseEvent<HTMLElement>, subtask: SubtaskOut) => {
    const actions: MenuAction[] = subtask.command?.state === 'failed' ? [
      ...(subtask.command.can_retry ? [{id: 'retry', label: 'Try again', icon: 'refresh', run: () => settleSubtask(subtask, 'retry')} satisfies MenuAction] : []),
      ...(subtask.command.can_move_back ? [{id: 'move-back', label: 'Move back', icon: 'undo', run: () => settleSubtask(subtask, 'move-back')} satisfies MenuAction] : []),
    ] : subtaskMenu(subtask, () => completeSubtask(subtask), () => openSubtask(subtask),
      () => drop([{item: {id: subtask.id, key: String(subtask.id), occurrence_start: null, title: subtask.title}, scope: 'this'}]));
    openContextMenu(event, event.currentTarget, actions);
  };

  /** The colours every one of these calendars offers its events, in the first's order. */
  const sharedColours = (list: (CalendarOut | undefined)[]) => {
    const [first, ...rest] = list.map((calendar): readonly CalendarColour[] => calendar?.event_colours ?? EVENT_COLOR_ID_COLOURS);
    return (first ?? EVENT_COLOR_ID_COLOURS).filter(colour => rest.every(colours => colours.includes(colour)));
  };

  /** A selection's: Copy, Colour (when every one is an event that can take it), Delete, Clear selection. */
  const selectionMenu = (list: ItemOut[]): MenuAction[] => {
    const deletable = list.filter(item => !item.read_only && !isDoneOccurrence(item));
    const colourable = list.every(item => !item.read_only && !item.command && item.kind === 'event' && !item.recurring);
    return [
      {id: 'copy', label: `Copy ${list.length} items`, icon: 'content_copy', hint: '⌘C', run: () => copy(list)},
      ...(colourable ? [{id: 'colour', group: 'colour', label: 'Colour', icon: 'contrast', run: () => {},
        inline: close => <ColourPanel item={null} calendar={undefined} colours={sharedColours(list.map(item => calendarsById.get(item.calendar_id)))} onPick={colour => {
          close();
          list.forEach(item => item.colour !== colour && recolour(item, colour));
        }} />} satisfies MenuAction] : []),
      {id: 'delete', group: 'delete', label: `Delete ${deletable.length} items`, icon: 'delete', hint: 'Del', danger: true, disabled: !deletable.length, run: () => remove(deletable)},
      {id: 'clear', group: 'clear', label: 'Clear selection', icon: 'close', hint: 'Esc', run: () => setSelection([])},
    ];
  };

  /**
   * Empty grid: a new event or task on that day (the event at a week slot's time, an hour long, or all
   * day from the week's all-day row), or the copied items pasted there, keeping their times as ⌘V does.
   */
  const dayMenu = (date: string, at: number | 'all' | null): MenuAction[] => [
    {id: 'new-event', label: 'New event here', icon: 'event', hint: 'C',
      run: () => newOn(date, 'event', at === null ? undefined : at === 'all' ? {start: null, end: null, days: 1} : {start: at, end: at + 60, days: 1})},
    {id: 'new-task', label: 'New task here', icon: 'task_alt', hint: 'D', run: () => newOn(date, 'task')},
    {id: 'paste', label: 'Paste here', icon: 'content_copy', hint: '⌘V', disabled: !clipboard.current.length, run: () => {
      selectDay(date);
      paste(date);
    }},
  ];

  /**
   * A right-click on the grid, the day's pane or search's results. On an item, its menu, selecting it
   * without the floating detail (a card open on another goes). On an item in a selection, the
   * selection's, which stays. On an empty day, a day head or the all-day row, the day's.
   */
  const onContextMenu = (event: ReactMouseEvent) => {
    const target = event.target as Element;
    const element = target.closest<HTMLElement>('[data-key]');
    const key = element?.dataset.key;
    if (element && key) {
      const item = drawn.find(one => one.key === key) ?? paneItems.find(one => one.key === key) ?? search.results.find(result => result.item.key === key)?.item;
      if (!item || item.id < 0) return;
      if (selection.length > 1 && selection.includes(key)) {
        openContextMenu(event, element, selectionMenu(selectedItems));
        return;
      }
      const date = element.closest<HTMLElement>('[data-date]')?.dataset.date ?? dayOf(item, zone) ?? selectedDay;
      if (!openContextMenu(event, element, itemMenu(item, date))) return;
      if (!element.closest('.daypop, .rpane')) setPopover(null);
      setAsk(null);
      rememberDay(item.key, date);
      navigate({page: 'calendar', date, item: null, at: null});
      setSelection([item.key]);
      return;
    }
    const day = target.closest<HTMLElement>('.cal-month .cell[data-date], .wk-dhead[data-date], .wk-acell[data-date]');
    if (day && !target.closest('.more')) openContextMenu(event, day, dayMenu(day.dataset.date!, day.matches('.wk-acell') ? 'all' : null));
  };

  /** The selection, the card, its anchor and the address go from an item to the one that takes its place. */
  const follow = (from: ItemOut, toId: number) => {
    const to = String(toId);
    setContinued(map => new Map(map).set(to, from.key));
    setSelection(keys => keys.map(key => (key === from.key ? to : key)));
    setPickedInPane(key => (key === from.key ? to : key));
    const day = knownDay(from.key) ?? from.due_date;
    if (day) rememberDay(to, day);
    moveAnchor(from.key, to);
    const now = currentRoute();
    if (now.page === 'calendar' && now.item === from.id && !now.at) navigate({...now, item: toId}, {replace: true});
  };

  /**
   * A held completion's moment is over: its done occurrence takes the row's place, and what was on
   * the task, which has moved on, follows. Once for each hold.
   */
  const handOver = (task: ItemOut, doneId: number) => {
    if (!holds.current.delete(task.key)) return;
    setHeld(list => list.filter(hold => hold.item.key !== task.key));
    follow(task, doneId);
  };

  const complete = (task: ItemOut, undoing = false) => {
    // A held row is on its way, as a pending one is: its check does nothing more. Undo of a completion
    // still held: its done occurrence takes its place now, and reopens (checkWhileHeld).
    const {handOver: ending, goes} = checkWhileHeld([...holds.current].map(([key, hold]) => ({key, doneId: hold.doneId})), task, undoing);
    for (const key of ending) handOver(holds.current.get(key)!.task, task.id);
    if (!goes) return;
    // A repeating task's done occurrence is another item, so the clicked row is held through its moment.
    const holding = task.recurring && !task.done;
    // Reopening its done occurrence removes that item and puts the task back: the task is held in its
    // place until the lists have it, so the card and the selection stay.
    const handingBack = task.recurring && task.done;
    const moment = new Promise<void>(resolve => window.setTimeout(resolve, DONE_HELD_MS));
    if (holding) {
      holds.current.set(task.key, {task, doneId: null});
      setHeld(list => [...list, {item: sending({...task, done: true}), doneId: null}]);
    }
    else setSending(map => new Map(map).set(task.key, sending({...task, done: !task.done})));
    void completeItem(task.id, !task.done, task.recurring ? task.due_date : null,
      command => {
        if (holding) {
          if (holds.current.has(task.key)) holds.current.set(task.key, {task, doneId: command.target_id});
          setHeld(list => list.map(one => (one.item.key === task.key ? {...one, doneId: command.target_id} : one)));
        } else if (handingBack) {
          // The task is drawn in the done occurrence's place from the answer on, and what was on the occurrence follows.
          setHeld(list => [...list, {item: sending({...task, id: command.target_id, key: String(command.target_id), done: false, done_at: null, can_reopen: false}), doneId: task.id}]);
          follow(task, command.target_id);
        }
      })
      // The undo goes to the item the change was on, a repeating task's done
      // occurrence after Complete and the task itself after Reopen.
      .then(command => {
        if (!undoing) said(`${task.done ? 'Reopened' : 'Completed'} ${task.title}`, () => complete({...task, id: command.target_id, key: String(command.target_id), done: !task.done}, true));
        // The lists have the task itself now.
        if (handingBack) setHeld(list => list.filter(one => one.doneId !== task.id));
        return holding ? moment.then(() => handOver(task, command.target_id)) : undefined;
      })
      .catch(toastFailure('Failed to complete'))
      .finally(() => {
        setSending(map => {
          const next = new Map(map);
          next.delete(task.key);
          return next;
        });
        // Refused, its row is the open task's again at once.
        if (holding && holds.current.delete(task.key)) setHeld(list => list.filter(one => one.item.key !== task.key));
      });
  };

  // A subtask's check says so with Undo, as its task's does. A repeating one's Undo reopens
  // the done occurrence the completion made.
  const completeSubtask = (subtask: SubtaskOut, undoing = false) => {
    void completeItem(subtask.id, !subtask.done)
      .then(command => {
        if (!undoing) said(`${subtask.done ? 'Reopened' : 'Completed'} ${subtask.title}`, () => completeSubtask({...subtask, id: command.target_id, done: !subtask.done}, true));
      })
      .catch(toastFailure(subtask.done ? 'Failed to reopen' : 'Failed to complete'));
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // ⌘F (even from another field) opens the search. Once it's open, the App focuses its field.
      const find = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f';
      if (!searching && find) {
        event.preventDefault();
        setDayPane(false);
        setPopover(null);
        setSearching(true);
        return;
      }
      if (isTyping(event) || event.defaultPrevented) return;
      // ⌘ or Ctrl alone puts the floating detail away, keeping its item selected, to make room for ⌘-click.
      if (event.key === 'Meta' || event.key === 'Control') {
        if (detailTarget && selectedItem) setSelection([selectedItem.key]);
        return;
      }
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      const command = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      const deletable = selectedItems.filter(item => !item.read_only && !isDoneOccurrence(item));
      let handled = true;
      if ((plain && event.key === 'ArrowLeft') || plainKey(event, 'p')) page(-1);
      else if ((plain && event.key === 'ArrowRight') || plainKey(event, 'n')) page(1);
      else if (plainKey(event, 't')) {
        echoKey('t');
        goToday();
      }
      else if (plainKey(event, 'm')) switchMode('month');
      else if (plainKey(event, 'w')) switchMode('week');
      else if (plainKey(event, 'c')) {
        echoKey('c');
        newItem('event');
      }
      else if (plainKey(event, 'd')) newItem('task');
      // E edits the selected item, its card open or put away by a second click or ⌘.
      else if (plainKey(event, 'e') && selectedItem && selectedItem.key !== handedKey && !selectedItem.read_only && !isDoneOccurrence(selectedItem) && (!selection.length || (selection.length === 1 && selection[0] === selectedItem.key))) {
        echoKey('e');
        // Handed to the editor, it's no longer held apart from its card, so Esc gives it back to one.
        if (selection.length) setSelection([]);
        editItem(selectedItem, !!detailTarget);
      }
      else if (plainKey(event, 'o') && detailTarget && openLink(detailTarget.item)) {
        // The open card's link, as its Open does.
        echoKey('o');
        window.open(openLink(detailTarget.item)!.url, '_blank', 'noopener');
      }
      else if (plain && (event.key === 'Delete' || event.key === 'Backspace') && deletable.length && !editor) remove(deletable);
      else if (command && event.key.toLowerCase() === 'c' && selectedItems.length && !window.getSelection()?.toString()) copy(selectedItems);
      else if (command && event.key.toLowerCase() === 'v' && clipboard.current.length && !editor) paste();
      else if (command && event.key.toLowerCase() === 'z' && undos.current.length && !editor) undos.current.pop()!();
      else if (searching && !editor && (plainKey(event, 'j') || plainKey(event, 'k'))) stepResult(plainKey(event, 'j') ? 1 : -1);
      else if (event.key === 'Escape') handled = escape();
      else handled = false;
      if (handled) event.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const movingTo = useMemo(() => new Map(ask?.kind === 'move' ? [[ask.item.key, ask.to]] : []), [ask]);
  const askAnchor = ask ? (ask.kind === 'move' || ask.kind === 'resize' ? {date: ask.to, key: `moving:${ask.item.key}`} : {date: ask.from, key: ask.item.key}) : null;
  const askTitle = ask ? {move: 'Move recurring event', resize: 'Change recurring event', delete: 'Delete recurring event', colour: 'Colour recurring event'}[ask.kind] : '';
  const askLine = ask?.kind === 'move' ? moveLine(ask.item.title, ask.from, ask.to, ask.changes.starts_at ?? null, zone)
    : ask?.kind === 'resize' ? `${ask.item.title} · ${timeRange(movedItem(ask.item, ask.changes), zone)}` : undefined;
  const gridItems = useMemo(() => visibleItems(drawn, shownBy), [drawn, shownBy]);
  const detailProps = {target: detailTarget, exit: handedKey && handedKey === selectedKey ? 'edit' as const : 'close' as const, timeZone: zone, actions,
    onClose: () => selectDay(selectedDay), onEdit: (target: DetailTarget) => editItem(target.item, true),
    // A subtask opened from the card keeps it. In the compact tier the editor lies over the
    // grid's right side, so the card glides clear of it while it's open, and back once it closes.
    room: compact && editor ? layout.rightPane : 0};

  // Overlays anchored to items, drawn in whichever grid shows: the recurring prompt and the failed card.
  const overlays = (
    <>
      {ask && askAnchor && (
        <AnchoredCard key={`${ask.kind}:${ask.item.key}`} className="pop scope-card" label={askTitle} anchor={askAnchor}>
          <ScopePrompt small title={askTitle} line={askLine}
            choices={scopeChoices(ask.from, ask.kind === 'move' || ask.kind === 'resize' ? ask.to : ask.from)} value={ask.scope}
            action={ask.kind === 'move' ? 'Move' : ask.kind === 'delete' ? 'Delete' : 'Save'}
            onChange={scope => setAsk({...ask, scope})} onConfirm={answer} onCancel={() => setAsk(null)} />
        </AnchoredCard>
      )}
      {failed && (
        <AnchoredCard key={`failed:${failed.command!.id}`} className="card float failed-card" label={failed.title}
          anchor={{date: dayOf(failed, zone) ?? selectedDay, key: failed.key}}>
          <FailedCard item={failed} calendar={calendarsById.get(failed.calendar_id)} timeZone={zone}
            onRetry={() => retry(failed)}
            onMoveBack={() => moveBack(failed.command!.id).catch(toastFailure('Failed to move it back'))}
            onClose={() => {
              setDismissed(set => new Set(set).add(failed.command!.id));
              if (selectedItem?.key === failed.key) selectDay(selectedDay);
            }} />
        </AnchoredCard>
      )}
    </>
  );

  return (
    <>
      <header data-theme="night" className="hd">
        <h1 className="hd-title cal-title num" key={titleKey} data-dir={titleMove.dir} data-view={mode}>
          {searching ? 'Search' : title}
        </h1>
        <span className="cal-step">
          <button className="ibtn sm" aria-label={`Previous ${mode}`} data-tip={`Previous ${mode} · ←`} onClick={() => page(-1)}><Icon name="chevron_left" /></button>
          <button className="btn ghost sm" data-tip="Today · T" data-hint="t" onClick={goToday}>Today</button>
          <button className="ibtn sm" aria-label={`Next ${mode}`} data-tip={`Next ${mode} · →`} onClick={() => page(1)}><Icon name="chevron_right" /></button>
        </span>
        {/* Search hides Month | Week. The grid still pages. */}
        {!searching && (
          <Segmented style={{marginLeft: 8}} value={mode} onChange={switchMode} onTab={switchMode}
            segments={[{value: 'month', label: 'Month', tip: 'Month · M'}, {value: 'week', label: 'Week', tip: 'Week · W'}]} />
        )}
        {!searching && <CalendarFilter calendars={allCalendars} projects={projects} />}
        <span className="grow" />
        {!searching && (
          <button className="ibtn cal-import-open" aria-label="Import .ics…" data-tip="Import .ics…" onClick={pickIcs}><Icon name="download" /></button>
        )}
        {compact && !searching && (
          <button className="ibtn cal-daypane" aria-label="The day" aria-pressed={dayPane} data-tip={dayPane ? 'Hide the day · Esc' : 'Show the day'}
            onClick={() => {
              if (!dayPane) setSearching(false);
              setDayPane(!dayPane);
            }}><Icon name="right_panel_open" /></button>
        )}
        {searching
          ? <SearchField search={{...search, active: true}} label="Search calendar" arrowDown autoFocus={!keptSearch} onEnter={selectResult} onEscape={escapeSearch} />
          : <button className="ibtn" aria-label="Search calendar" data-tip="Search · ⌘F" onClick={() => {
            setDayPane(false);
            setPopover(null);
            setSearching(true);
          }}><Icon name="search" /></button>}
        <button className="btn cal-new" data-hint="c" data-tip="New event · C" onClick={() => newItem('event')}><Icon name="add" size={17} /><span className="cal-new-label">New</span><span className="kbd">C</span></button>
        {/* The file picker behind Import .ics…, last so the header's buttons stay side by side. */}
        <input ref={icsInput} type="file" accept={ICS_ACCEPT} hidden aria-hidden="true" tabIndex={-1} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) openIcs(file);
        }} />
      </header>
      {/* A file over the right pane, which the grid hasn't taken, is refused there rather than opened in the tab. */}
      <div className="content cal-content" onContextMenu={onContextMenu}
        onDragOver={event => {
          if (event.defaultPrevented || !dragsFile(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'none';
        }}
        onDrop={event => {
          if (event.defaultPrevented || !dragsFile(event)) return;
          event.preventDefault();
        }}>
        {/* In the compact tier the day's pane isn't drawn (calendar.css): its sources' health lines
            sit atop the grid instead, so a failing one still shows. */}
        {compact && <div className="cal-health"><HealthLines now={now} timeZone={zone} /></div>}
        {mode === 'week' ? (
          <WeekGrid enter={zoom?.to === 'week' ? zoom.y : null} onEntered={() => setZoom(null)} week={week} weekJump={view.weekJump} today={today} selectedDay={paneDay} selected={selected} looks={looks} items={gridItems} byDay={byDay} weather={weather}
            calendars={calendarsById} now={now} timeZone={zone} scroll={view.scroll} popover={popover} onSelectDay={clickDay} onSelectItem={selectItem} onPopover={setPopover}
            onWeek={showWeek} onCreate={createAt} onChange={onWeekChange} onSlotMenu={(event, date, minutes) => openContextMenu(event, event.currentTarget, dayMenu(date, minutes))} onComplete={task => complete(task)}
            detail={detailProps} overlays={overlays} fileDrop={fileDrop} />
        ) : (
          <MonthGrid enter={zoom?.to === 'month' ? zoom.y : null} onEntered={() => setZoom(null)} shown={shown} today={today} selectedDay={paneDay} selected={selected} looks={looks} byDay={byDay} items={gridItems} weather={weather} calendars={calendarsById}
            now={now} timeZone={zone} scroll={view.scroll} popover={popover} onShownMonth={setShownMonth} onSelectDay={clickDay}
            onSelectItem={selectItem} onPopover={setPopover} onDrop={onDrop} onNew={newOn} onComplete={task => complete(task)} detail={detailProps} overlays={overlays} fileDrop={fileDrop} />
        )}
        {editor ? (
          <Editor key={editor.seq} open={editor} calendars={calendars} today={today} timeZone={zone} handed={editor.handed}
            dayItems={date => byDay.get(date) ?? EMPTY_ITEMS} onPreview={onPreview}
            onCreate={input => {
              closeEditor();
              // An .ics draft is imported with its iCalUID.
              if (editor.ics) void importFromEditor(input.calendar_id, calendarsById.get(input.calendar_id)?.name ?? 'the calendar', editedImport(editor.ics, input));
              else create([input], `Failed to create ${input.title}`, null);
            }}
            onSave={(item, changes, scope) => {
              closeEditor();
              // A subtask whose date came off leaves the grid, so the change says so, with Undo.
              send(item, changes, scope, 'Failed to change', changes.due_date === null ? `Took the date off ${item.title}` : null);
            }}
            onDelete={item => {
              closeEditor();
              remove([item]);
            }}
            onClose={closeEditor} onEscape={() => (detailTarget || !popover ? escape() : closeEditor())} onDirty={setEditorDirty} onKeep={keepDraft} place={editor.place} />
        ) : review ? (
          <ImportPane review={review} calendars={googleCalendars} fallback={setCalendar(lit, googleCalendars, googleCalendars.find(one => one.visible)?.id ?? googleCalendars[0]?.id ?? null)} timeZone={zone} />
        ) : searching ? (
          <SearchPane search={search} calendars={calendarsById} selected={selected} today={today} timeZone={zone} onSelect={result => selectResult(result, true)} />
        ) : compact && !dayPane ? null : (
          <DayPane date={selectedDay} today={today} loading={!dayMonth || !calendars} items={paneItems}
            failed={dayFailed ? <LoadFailed what="this day" loads={[dayMonthLoad, calendarsLoad]} /> : null} hidden={paneHidden} forecast={dayWeather?.find(day => day.date === selectedDay)} calendars={calendars}
            selected={selected} now={now} timeZone={zone} movingTo={movingTo} onSelectItem={item => selectItem(item, selectedDay, null, false, true)} onNew={newItem} onComplete={task => complete(task)} onCompleteSubtask={subtask => completeSubtask(subtask)} onSettleSubtask={settleSubtask} onReorderSubtasks={reorder}
            onAddSubtask={addSubtask} onOpenSubtask={openSubtask} onSubtaskMenu={checklistMenu} onShowAll={() => showHidden(calendars ?? [], projects)} />
        )}
      </div>
    </>
  );
}
