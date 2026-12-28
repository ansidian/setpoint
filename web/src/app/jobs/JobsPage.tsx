// The Jobs page (boards 32, 32b, 33, 36a, 36b, 40): the header (Jobs, the status
// filter with its counts, Per week, Search jobs `/`), Needs you above the table,
// the table and the application's detail where the reading pane sits. Search (`/` or a click) turns
// the header into Search. Its results replace the table's rows as the user types, company or role
// first, then a match only in a JD's text with its line. Needs you folds away while a query is in.
//
// Needs you's answers and the corrections, each with its toast and Undo (act.ts). A row's
// right-click opens its actions at the pointer. More's Edit company and Edit title (or the
// right-click's) open the application with that field in edit.
//
// A Needs you item's subject opens its email where the detail sits (ItemEmail.tsx), and an
// application in its Assign to… opens that application's first email there. It's held here rather
// than in the address, because it's a look at an email and nothing comes back to it on a reload.
//
// The Pinned shelf sits under the headings, newest pin first under every filter and
// sort. Search replaces it with the table, a pinned application found among the results.
//
// Keys: `J` / `K` move through Needs you's items, the shelf's rows and then the table's. With an
// application open, they open the next and previous one. With an item's email open, they open the
// next and previous email of its list. Enter opens. `P` pins or unpins the open application, else
// the one under the cursor. `O` opens the posting. `/` searches. Esc folds an unfolded posting, then
// closes the detail or the email (in a narrow window, Back), then clears the query, then leaves
// search. `4` is the shell's (App.tsx).
//
// The states (States.tsx, 38a–38c): the AI down and the history pass's lines at the top of the column,
// and Jobs off's one line, its header "Jobs" alone. Settings › Jobs's Show arrives at
// /jobs/from-history, From history unfolded.
//
// From mail: an application open as the page mounts (Open in Jobs, Full posting, a reload)
// arrives with its pane simply there, no slide. /jobs/12/posting arrives scrolled to its full posting
// and unfolded. /jobs?q=… arrives searched, the query in the field (Applied before). The
// address then drops what it carried, so a reload or Back doesn't do it again.
//
// Live: a `jobs` event refreshes what's on screen (logic/live.ts). An application that lands takes its
// place by the sort and settles from `sub2` over 900 ms. A row an email moves on crossfades its status
// and settles the same way. In a filtered view a row stays put until the next visit.
import type {ApplicationOut, ApplicationRowOut, JdCandidateOut, JobEventOut, JobsPageOut, JobsSearchOut, NeedsYouItemOut} from '@setpoint/shared';
import type {MouseEvent as ReactMouseEvent} from 'react';
import {useKept, useKeptScroll} from '../keptPlace.ts';
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {timeZone as userZone} from '../../api/auth.ts';
import {getJson, updateCached, useResource} from '../../api/client.ts';
import {localDate} from '../../logic/format.ts';
import type {Route} from '../../logic/route.ts';
import {motion, news as arrivals} from '../../tokens.ts';
import {Icon} from '../../ui/Icon.tsx';
import {echoKey, isTyping, plainKey} from '../../ui/keys.ts';
import {useAccounts} from '../accounts.ts';
import {useNow} from '../clock.ts';
import {useCompact} from '../Phone.tsx';
import type {Travel} from '../Reader.tsx';
import {navigate} from '../router.ts';
import {copyText, takesContextMenu} from '../ContextMenu.tsx';
import {Bar, LoadFailed, Sk, useLoadFailed} from '../states/Loading.tsx';
import {useHold} from '../hold.ts';
import {showToast, toastFailure} from '../toast.ts';
import {act} from './act.ts';
import {
  applicationPath, deleteApplication, editApplication, JOBS_PATH, lookUp, mergeWith, moveEvent, noneOfThese, notAboutThis, notAnApplication, notThisPosting,
  pickCandidate, searchPath, setPinned, setStatus,
} from './api.ts';
import {EmptyPaneButton, useEmptyPane} from '../EmptyPane.tsx';
import type {PaneTrouble} from '../EmptyPane.tsx';
import {JobsDay, PANE_PATHS} from './JobsDay.tsx';
import {openSettings} from '../settings/store.ts';
import {JobsMenu} from './Menu.tsx';
import type {MenuAnchor, MenuSpec} from './Menu.tsx';
import {columnVars, resetColumnWidths, useColumnWidths} from './columns.ts';
import {headingMenu, rowMenu} from './menus.ts';
import type {CorrectionActions} from './menus.ts';
import {Detail} from './Detail.tsx';
import type {FullPostingHandle} from './FullPosting.tsx';
import {ItemEmail} from './ItemEmail.tsx';
import {needKey, NeedsYou} from './NeedsYou.tsx';
import {PerWeek} from './PerWeek.tsx';
import {StatusFilter} from './StatusFilter.tsx';
import {JobsLines, JobsOff} from './States.tsx';
import {HeaderRow, rowKey, Rows, TableRows, takenAway} from './Table.tsx';
import {DEFAULT_SORT, pickWords, readingLine, shelfAndTable, sortRows, STATUS_LABELS, tabTitle, titleOf} from './words.ts';
import type {Filter, Sort} from './words.ts';
import {useListFade} from '../../ui/Segmented.tsx';
import './jobs.css';

type JobsRoute = Extract<Route, {page: 'jobs'}>;

const matches = (row: ApplicationRowOut, filter: Filter) => filter === 'all' || row.status === filter;

/** What changed between two answers: the applications that landed, and those an email moved on. */
function changes(before: JobsPageOut | undefined, after: JobsPageOut): {landed: number[]; moved: number[]} {
  if (!before) return {landed: [], moved: []};
  const was = new Map(before.rows.map(row => [row.id, row]));
  const landed: number[] = [];
  const moved: number[] = [];
  for (const row of after.rows) {
    const old = was.get(row.id);
    if (!old) landed.push(row.id);
    else if (old.status !== row.status || old.step !== row.step) moved.push(row.id);
  }
  return {landed, moved};
}

export function JobsPage({route}: {route: JobsRoute}) {
  const now = useNow();
  const zone = userZone();
  const today = localDate(now, zone);
  const compact = useCompact();
  const {byId: accounts} = useAccounts();
  const load = {path: JOBS_PATH, ...useResource<JobsPageOut>(JOBS_PATH)};
  const page = load.data;
  const failed = useLoadFailed([load]);
  // Off (38c), the page is its one line: no header numbers, no search, nothing for the keys.
  const enabled = page?.enabled ?? true;

  // The filter, sort, cursor and search come back with the page (app/keptPlace.ts). A query from mail is the page's anew.
  const [filter, setFilter] = useKept<Filter>('filter', 'all');
  const [sort, setSort] = useKept<Sort>('sort', DEFAULT_SORT);
  const [cursor, setCursor] = useKept<string | null>('cursor', null);

  // Search (36a, 36b): its own state, never mail's.
  const [searching, setSearching] = useKept('searching', Boolean(route.q));
  const [query, setQuery] = useKept('query', route.q ?? '');
  // Searched from mail, or kept from before: the field shows the query, without taking focus, so J / K and Esc are the page's.
  const arrivedSearching = useRef(searching);
  const q = searching ? query.trim() : '';
  const {data: answer} = useResource<JobsSearchOut>(q ? searchPath(q) : null);
  // The results as last answered for a query, so typing never blanks them between answers.
  const [found, setFound] = useKept<JobsSearchOut | null>('found', null);
  if (answer && answer !== found && answer.query === q) setFound(answer);
  const results = q && found ? found : null;
  const field = useRef<HTMLInputElement>(null);
  // Where the table stood when search began, to come back to (36a: "at their scroll").
  const scroller = useRef<HTMLDivElement>(null);
  useListFade(scroller, filter);
  const tableScroll = useRef(0);
  const enterSearch = () => {
    if (!searching) tableScroll.current = scroller.current?.scrollTop ?? 0;
    setSearching(true);
    field.current?.focus();
    field.current?.select();
  };
  // Turned on from the glass alone (a narrow header), the field shows first, then takes focus.
  useEffect(() => {
    if (arrivedSearching.current) {
      arrivedSearching.current = false;
      return;
    }
    if (searching && document.activeElement !== field.current) field.current?.focus();
  }, [searching]);
  const leaveSearch = () => {
    setSearching(false);
    setQuery('');
    setFound(null);
    field.current?.blur();
    requestAnimationFrame(() => scroller.current?.scrollTo({top: tableScroll.current}));
  };

  // Arrivals and moves (board 38a), from one answer to the next.
  const [seen, setSeen] = useState<{page: JobsPageOut | undefined; landed: Set<number>; moved: Set<number>}>({page, landed: new Set(), moved: new Set()});
  if (page && page !== seen.page) {
    const {landed, moved} = changes(seen.page, page);
    setSeen({page, landed: landed.length ? new Set(landed) : seen.landed, moved: moved.length ? new Set(moved) : seen.moved});
  }
  useEffect(() => {
    if (!seen.landed.size && !seen.moved.size) return;
    const timer = window.setTimeout(() => setSeen(current => ({...current, landed: new Set(), moved: new Set()})), arrivals.landedMs);
    return () => window.clearTimeout(timer);
  }, [seen.landed, seen.moved]);

  // A filtered view holds its rows for the visit: one an email moves out of the filter stays put.
  const rows = useMemo(() => page?.rows ?? [], [page]);
  const [hold, setHold] = useKept<{filter: Filter; ids: ReadonlySet<number>}>('hold', {filter: 'all', ids: new Set()});
  const held = useMemo(() => (hold.filter === filter ? hold.ids : new Set<number>()), [hold, filter]);
  // Memoized, so the table's rows (and their folds) change only when the page's answer or the filter does.
  const filtered = useMemo(() => rows.filter(row => matches(row, filter) || held.has(row.id)), [rows, filter, held]);
  if (filter !== 'all' && (hold.filter !== filter || filtered.some(row => !held.has(row.id)))) setHold({filter, ids: new Set(filtered.map(row => row.id))});
  // Pinned ones are on the shelf, under every filter, and not again in the table.
  const {shelf, table} = useMemo(() => shelfAndTable(rows, filtered, sort), [rows, filtered, sort]);

  // What J / K move through: Needs you's items, then the rows. In search, its results in order.
  const corRows = useMemo(() => (results ? sortRows(results.company_or_role, sort) : []), [results, sort]);
  const jdRows = useMemo(() => (results ? sortRows(results.in_jd.map(each => each.row), sort) : []), [results, sort]);
  const lines = useMemo(() => new Map(results?.in_jd.map(each => [each.row.id, each.line]) ?? []), [results]);
  const shownRows = !enabled ? [] : results ? [...corRows, ...jdRows] : [...shelf, ...table];
  const needs = !q && page?.enabled ? page.needs_you : [];
  const keys = [...needs.map(item => needKey(item.id)), ...shownRows.map(row => rowKey(row.id))];

  const open = route.open;
  // An application open as the page mounts arrives: its pane is simply there until it closes (37b).
  const [arriving, setArriving] = useState(open !== null);
  // The table's scroll comes back with the page, once its rows are there.
  useKeptScroll('list', () => scroller.current, page !== undefined && (!q || found !== null));
  if (arriving && open === null) setArriving(false);
  // Full posting from mail: that application's posting arrives unfolded, once.
  const [unfold, setUnfold] = useState(route.posting ? open : null);
  if (unfold !== null && open !== unfold) setUnfold(null);
  // Settings › Jobs's Show: From history unfolds, each time it's asked, even with the page already here.
  const [historyAsks, setHistoryAsks] = useState({route, count: route.history ? 1 : 0});
  if (historyAsks.route !== route) setHistoryAsks({route, count: historyAsks.count + (route.history ? 1 : 0)});
  // What the address carried from mail or Settings is spent once it's here.
  useEffect(() => {
    if (route.posting || route.q || route.history) navigate({page: 'jobs', open: route.open}, {replace: true});
  }, [route.posting, route.q, route.history, route.open]);
  const openRow = open === null ? undefined : shownRows.find(row => row.id === open) ?? rows.find(row => row.id === open);
  const {data: detail} = useResource<ApplicationOut>(open === null ? null : applicationPath(open));
  const titled = openRow ?? (detail?.id === open ? detail : undefined);
  useEffect(() => {
    document.title = tabTitle(open === null ? null : titled ?? null);
  }, [open, titled]);

  // The item whose email is open where the detail sits. An application opening takes the pane. An
  // item answered takes its email with it once it's left the page's answer. Refused, it never left.
  const [reading, setReading] = useState<{item: number; message: number; history: boolean; travel: Travel | null; of: string | null} | null>(null);
  if (reading && page && (open !== null || ![...page.needs_you, ...page.from_history].some(item => item.id === reading.item))) setReading(null);
  const email = useHold(reading, compact ? motion.medium : motion.fast);
  // The pane beside the table: the application, else an item's email, else empty.
  const pane = useEmptyPane(open !== null || email.shown !== null, PANE_PATHS);
  // The AI down folds into the empty pane's foot as well as its line over the table.
  const down = page ? readingLine(page.reading, page.history, now, zone) : null;
  const paneTrouble: PaneTrouble[] = down
    ? [{text: down, glyph: 'warning', ...(page?.reading.retrying ? {} : {fix: {label: 'Settings › AI', run: () => openSettings('ai')}})}]
    : [];

  // Closing: the content fades over 120 ms (in a narrow window it slides off over 180), then the pane goes.
  const [leaving, setLeaving] = useState(false);
  const leaveTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);
  const go = (id: number | null) => {
    window.clearTimeout(leaveTimer.current);
    setLeaving(false);
    navigate({page: 'jobs', open: id});
  };
  const openAt = (id: number) => {
    setCursor(rowKey(id));
    go(id);
  };
  const close = () => {
    if (open === null || leaving) return;
    setLeaving(true);
    leaveTimer.current = window.setTimeout(() => go(null), compact ? motion.medium : motion.fast);
  };
  const read = (item: NeedsYouItemOut, travel: Travel | null = null) => {
    if (item.message_id === null) return;
    go(null);
    setReading({item: item.id, message: item.message_id, history: item.from_history, travel, of: null});
    if (!item.from_history) setCursor(needKey(item.id));
  };
  /** An application's first email, the one that started it, for the item being assigned; the last asked wins. */
  const looking = useRef(0);
  const lookAt = (item: NeedsYouItemOut, row: ApplicationRowOut) => {
    const ask = ++looking.current;
    void getJson<ApplicationOut>(applicationPath(row.id)).then(detail => {
      if (ask !== looking.current) return;
      const message = detail.timeline.find(event => event.message_id !== null)?.message_id ?? null;
      if (message === null) return void showToast(`No email left for ${titleOf(row)}`);
      go(null);
      setReading({item: item.id, message, history: item.from_history, travel: null, of: titleOf(row)});
    }, toastFailure('Failed to open the email'));
  };
  // The emails J / K step through: those of the list the open one came from.
  const emails = (reading?.history ? page?.from_history : page?.needs_you)?.filter(item => item.message_id !== null) ?? [];
  const emailBeside = (delta: 1 | -1) => {
    const at = emails.findIndex(item => item.id === reading?.item);
    return at === -1 ? null : emails[at + delta] ?? null;
  };
  const stepEmail = (delta: 1 | -1) => {
    const next = emailBeside(delta);
    if (!next) return;
    read(next, delta === 1 ? 'next' : 'prev');
    if (!next.from_history) scrollTo(needKey(next.id));
  };
  const onRowClick = (id: number) => (id === open ? close() : openAt(id));
  const rowIds = shownRows.map(row => row.id);
  const neighbour = (delta: 1 | -1) => {
    if (open === null) return null;
    const at = rowIds.indexOf(open);
    return at === -1 ? (rowIds[0] ?? null) : rowIds[at + delta] ?? null;
  };
  const scrollTo = (key: string) => requestAnimationFrame(() => scroller.current?.querySelector(`[data-key="${key}"]`)?.scrollIntoView({block: 'nearest'}));
  const step = (delta: 1 | -1) => {
    const next = neighbour(delta);
    if (next === null) return;
    openAt(next);
    scrollTo(rowKey(next));
  };
  const posting = useRef<FullPostingHandle>(null);
  const postingLink = () => document.querySelector<HTMLAnchorElement>('.jb-pane .rd-tools a[data-hint="o"]')?.href ?? null;

  /** Pin or Unpin: `P`, the menus, the detail's tool and the shelf's Unpin. */
  const togglePin = (row: ApplicationRowOut) => void act(() => setPinned(row.id, row.pinned_at === null), row.pinned_at === null
    ? {done: 'Pinned', tone: 'pinned', failed: 'Failed to pin'}
    : {done: 'Unpinned', failed: 'Failed to unpin'});

  // Attached again with each render, before any key can come (as News's are).
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        // Off, there's no field: it stays the browser's.
        if (!enabled) return;
        event.preventDefault();
        enterSearch();
        return;
      }
      if (isTyping(event) || event.defaultPrevented) return;
      const run = (action: () => void) => {
        event.preventDefault();
        action();
      };
      const move = (delta: 1 | -1) => run(() => {
        if (reading !== null) return stepEmail(delta);
        if (open !== null) return step(delta);
        const at = cursor === null ? -1 : keys.indexOf(cursor);
        const next = keys[at === -1 ? (delta === 1 ? 0 : keys.length - 1) : Math.min(keys.length - 1, Math.max(0, at + delta))] ?? null;
        setCursor(next);
        if (next) scrollTo(next);
      });
      if (plainKey(event, 'j')) move(1);
      else if (plainKey(event, 'k')) move(-1);
      else if (plainKey(event, 'Enter') && cursor?.startsWith('r:') && keys.includes(cursor)) run(() => openAt(Number(cursor.slice(2))));
      else if (plainKey(event, 'p') && enabled && reading === null) {
        const id = open ?? (cursor?.startsWith('r:') && keys.includes(cursor) ? Number(cursor.slice(2)) : null);
        const row = id === null ? undefined : rows.find(each => each.id === id) ?? (detail?.id === id ? detail : undefined);
        if (row) {
          echoKey('p');
          run(() => togglePin(row));
        }
      }
      else if (plainKey(event, 'Enter') && cursor?.startsWith('n:') && !(event.target instanceof Element && event.target.closest('.acts'))) {
        const item = needs.find(each => needKey(each.id) === cursor);
        if (item && item.message_id !== null) run(() => read(item));
      } else if (plainKey(event, '/') && enabled) run(enterSearch);
      else if (plainKey(event, 'o') && open !== null) {
        const link = postingLink();
        if (link) {
          echoKey('o');
          run(() => window.open(link, '_blank', 'noopener'));
        }
      } else if (plainKey(event, 'Escape')) {
        if (posting.current?.escape()) run(() => {});
        else if (reading !== null) run(() => setReading(null));
        else if (open !== null) run(close);
        else if (pane.shown) run(pane.close);
        else if (searching && query) run(() => setQuery(''));
        else if (searching) run(leaveSearch);
        else if (cursor !== null) run(() => setCursor(null));
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  // ---- The corrections, each said in the toast with its Undo ----
  const [editing, setEditing] = useState<{id: number; field: 'company' | 'title'} | null>(null);
  // Another application opened: no field in edit.
  if (editing && editing.id !== open) setEditing(null);
  const [rowMenuOpen, setRowMenuOpen] = useState<{spec: MenuSpec; anchor: MenuAnchor} | null>(null);
  const columnWidths = useColumnWidths();
  /** A row a correction takes away folds out. Refused, it stays, and once gone it's forgotten. */
  const takeAway = (id: number, send: () => ReturnType<typeof act>) => {
    takenAway.add(id);
    void send().then(change => {
      if (!change) takenAway.delete(id);
      else window.setTimeout(() => takenAway.delete(id), motion.medium * 4);
    });
  };
  const edit = (row: ApplicationRowOut, field: 'company' | 'title') => {
    if (open !== row.id) openAt(row.id);
    setEditing({id: row.id, field});
  };
  const correctionsFor = (row: ApplicationRowOut): CorrectionActions => ({
    pin: () => togglePin(row),
    editCompany: () => edit(row, 'company'),
    editTitle: () => edit(row, 'title'),
    setStatus: status => void act(() => setStatus(row.id, status), {
      done: status ? `Set to ${STATUS_LABELS[status]}` : 'Status left to the emails', failed: 'Failed to set the status',
    }),
    merge: other => takeAway(other.id, () => act(() => mergeWith(row.id, other.id), {done: 'Merged', failed: 'Failed to merge'})),
    notThisPosting: () => void act(() => notThisPosting(row.id), {done: 'JD taken away', failed: 'Failed to take the JD away'}),
    lookUpAgain: () => void lookUp(row.id).then(() => showToast('Looking for the posting'), toastFailure('Failed to look it up')),
    notAnApplication: () => {
      if (open === row.id) close();
      takeAway(row.id, () => act(() => notAnApplication(row.id), {done: `Hidden ${row.company}`, tone: 'gone', failed: 'Failed to hide'}));
    },
    remove: () => {
      if (open === row.id) close();
      takeAway(row.id, () => act(() => deleteApplication(row.id), {done: `Deleted ${row.company}`, tone: 'gone', failed: 'Failed to delete'}));
    },
  });
  /** The title or company in place: shown at once, then saved. Refused, it's what it was. */
  const save = (field: 'company' | 'title', value: string) => {
    if (open === null) return;
    const id = open;
    setEditing(null);
    const put = <T extends {id: number}>(data: T) => (data.id === id ? {...data, [field]: value} : data);
    updateCached<ApplicationOut>(applicationPath(id), put);
    updateCached<JobsPageOut>(JOBS_PATH, data => ({...data, rows: data.rows.map(put)}));
    void act(() => editApplication(id, {[field]: value}), {
      done: field === 'title' ? 'Title changed' : 'Company changed', failed: field === 'title' ? 'Failed to change the title' : 'Failed to change the company',
    });
  };
  const move = (event: JobEventOut, to: ApplicationRowOut) => open !== null && void act(() => moveEvent(event.id, open, to.id), {done: `Moved to ${titleOf(to)}`, failed: 'Failed to move'});
  const takeOff = (event: JobEventOut) => void act(() => notAboutThis(event.id), {done: 'Back in Needs you', failed: 'Failed to take it off'});
  const pick = (candidate: JdCandidateOut | null) => {
    if (open === null) return;
    const company = (openRow ?? detail)?.company ?? '';
    void (candidate
      ? act(() => pickCandidate(open, candidate.id), pickWords(candidate, company))
      : act(() => noneOfThese(open), {done: `None of these for ${company}`, failed: 'Failed to turn them down'}));
  };
  // A row's right-click: its actions at the pointer. The cursor moves to it, and it doesn't open.
  const zoom = () => (document.documentElement as HTMLElement & {currentCSSZoom?: number}).currentCSSZoom || 1;
  const onRowMenu = (row: ApplicationRowOut, event: ReactMouseEvent<HTMLElement>, condensed = false) => {
    if (!takesContextMenu(event, event.currentTarget)) return;
    event.preventDefault();
    if (!condensed) setCursor(rowKey(row.id));
    const link = row.jd.link;
    setRowMenuOpen({
      anchor: {point: {x: event.clientX / zoom(), y: event.clientY / zoom()}},
      spec: rowMenu(row, rows, today, {
        ...correctionsFor(row),
        open: () => openAt(row.id),
        openPosting: () => link && window.open(link, '_blank', 'noopener'),
        copy: text => copyText(text),
      }, condensed),
    });
  };

  // The headings' right-click: Reset column widths, at the pointer, as a row's menu opens.
  const onHeadingMenu = (event: ReactMouseEvent<HTMLElement>) => {
    if (!takesContextMenu(event, event.currentTarget)) return;
    event.preventDefault();
    setRowMenuOpen({anchor: {point: {x: event.clientX / zoom(), y: event.clientY / zoom()}}, spec: headingMenu({reset: resetColumnWidths})});
  };

  const onPoint = (key: string) => key !== cursor && setCursor(key);
  const rowState = (row: ApplicationRowOut) => ({
    cursor: cursor === rowKey(row.id), open: open === row.id, landed: seen.landed.has(row.id) || seen.moved.has(row.id), moved: seen.moved.has(row.id),
  });
  const rowProps = {rowState, query: q || null, now, timeZone: zone, today, onPoint, onClick: onRowClick, onMenu: onRowMenu};

  return (
    <>
      <header data-theme="night" className="hd jb-hd">
        <h1 className="hd-title" key={searching ? 'search' : 'jobs'}>{searching ? 'Search' : 'Jobs'}</h1>
        {!searching && page?.enabled && <StatusFilter counts={page.counts} value={filter} onChange={setFilter} />}
        <span className="grow" />
        {!searching && page?.enabled && <PerWeek weeks={page.weeks} today={today} />}
        {enabled && <EmptyPaneButton pane={pane} />}
        {enabled && (
          <label className={searching ? 'search active' : 'search'} onClick={() => !searching && enterSearch()}>
            <span className="glass"><Icon name="search" size={16} /></span>
            <input ref={field} className="grow" placeholder="Search jobs" aria-label="Search jobs" value={query}
              onFocus={enterSearch} onChange={event => setQuery(event.target.value)}
              onBlur={() => {
                if (!query.trim()) leaveSearch();
              }}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  if (query) setQuery('');
                  else leaveSearch();
                } else if (event.key === 'Enter' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  field.current?.blur();
                  const first = shownRows[0];
                  if (first) setCursor(rowKey(first.id));
                }
              }} />
            <span className="kbd">{searching ? 'Esc' : '/'}</span>
          </label>
        )}
      </header>
      <div className="content">
        <section className="jb-col" style={columnVars(columnWidths)} aria-label={q ? `Applications matching ${q}` : 'Applications'}>
          {page?.enabled && !q && <JobsLines page={page} now={now} timeZone={zone} />}
          {!page ? (failed ? <LoadFailed what="Jobs" loads={[load]} /> : <TableSkeleton />) : !page.enabled ? <JobsOff /> : (
            <div className="jb-scroll jb-tbl" ref={scroller}>
              <NeedsYou items={page.needs_you} history={page.from_history} rows={rows} accounts={accounts} cursor={cursor} folded={Boolean(q)} now={now} timeZone={zone}
                unfoldHistory={historyAsks.count} reading={reading} onPoint={onPoint} onOpen={openAt}
                onRead={item => (item.id === reading?.item && reading.of === null ? setReading(null) : read(item))} onLook={lookAt} />
              <HeaderRow sort={sort} first={!page.needs_you.length && !page.from_history.length || Boolean(q)} onSort={setSort} onMenu={onHeadingMenu} />
              {results ? (
                <>
                  {corRows.length > 0 ? (
                    <div className="gh sr"><Icon name="business" size={14} />Company or role <span className="n">{corRows.length}</span></div>
                  ) : (
                    <div className="jb-none"><Icon name="search_off" size={16} /><span>{jdRows.length ? `No company or role matches “${q}”` : `No application matches “${q}”`}</span></div>
                  )}
                  <Rows rows={corRows} {...rowProps} />
                  {jdRows.length > 0 && <div className={corRows.length ? 'gh' : 'gh sr'}><Icon name="description" size={14} />In a job description <span className="n">{jdRows.length}</span></div>}
                  <Rows rows={jdRows} lines={lines} {...rowProps} />
                </>
              ) : <TableRows shelf={shelf} rows={table} {...rowProps} onUnpin={togglePin} />}
            </div>
          )}
        </section>
        {open !== null && (
          <Detail id={open} row={openRow} accounts={accounts} now={now} timeZone={zone} today={today} leaving={leaving} arrived={arriving} unfolded={unfold === open}
            canStep={{previous: neighbour(-1) !== null, next: neighbour(1) !== null}} onStep={step} onClose={close} onOpen={openAt}
            onEmail={messageId => navigate({page: 'inbox', open: messageId})} postingRef={posting}
            rows={rows} corrections={correctionsFor} editing={editing?.id === open ? editing.field : null}
            onEdit={field => setEditing(field === null ? null : {id: open, field})} onSave={save} onMove={move} onNotAboutThis={takeOff} onPick={pick} />
        )}
        {email.shown !== null && open === null && (
          <ItemEmail id={email.shown.message} of={email.shown.of} travel={email.shown.travel} accounts={accounts} now={now} timeZone={zone} leaving={email.closing}
            canStep={{previous: emailBeside(-1) !== null, next: emailBeside(1) !== null}} onStep={stepEmail} onClose={() => setReading(null)}
            onInbox={() => navigate({page: 'inbox', open: email.shown!.message})} />
        )}
        {pane.drawn && enabled && (
          <JobsDay settle={pane.settle} trouble={paneTrouble} timeZone={zone} today={today} onOpen={openAt}
            onMenu={(id, event) => { const row = rows.find(each => each.id === id); if (row) onRowMenu(row, event, true); }} />
        )}
      </div>
      {rowMenuOpen && <JobsMenu spec={rowMenuOpen.spec} anchor={rowMenuOpen.anchor} onClose={() => setRowMenuOpen(null)} />}
    </>
  );
}

/** Until the page's first answer: the table's header and rows in their shapes. */
function TableSkeleton() {
  const widths = [118, 96, 132, 104, 88, 124, 110, 92, 128, 100];
  return (
    <Sk kind="jobs" className="sk-list jb-tbl">
      {widths.map((w, index) => (
        <div key={index} className="jb-tr">
          <span /><Bar w={w} /><Bar w={`${40 + (index * 7) % 30}%`} /><Bar w={36} /><Bar w={90} /><Bar w={18} />
        </div>
      ))}
    </Sk>
  );
}
