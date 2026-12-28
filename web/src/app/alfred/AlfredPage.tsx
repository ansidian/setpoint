// Alfred's page, beside Inbox, Calendar, News and Jobs: his Chats and his Check-ins.
//
// Chats: every conversation, kept until deleted, newest first, a chat opening beside the list as an
// email opens beside the Inbox's, and continued there. A row shows the chat's name, when it was last
// used and the start of its last answer, with the unread dot and weight while a check-in's result
// in it waits to be read, and the clock and time of the next check-in set up in it. Archived (the
// fold row after the last chat) lists the chats untouched past Settings › Alfred's time or archived
// by hand: each opens read-only until Unarchive. Search chats (⌘F with no chat open) finds
// chats by anything said in them, Archived included, the matching words under each name. It is the
// mail pages' field (search/Search.tsx), so its focus dims the page around it as theirs does.
//
// ⌘F with a chat open searches that chat instead, as it searches the open email on the Inbox
// (search/find.ts): the same field names the chat and counts its matches, Enter and ⇧Enter step
// through them, and the rest of the page dims while it has the keys. It reads everything said in the
// chat, the questions, the answers (a stopped one's words, and his words as he writes them) and what
// its cards hold (the emails, events and applications it rests on, a draft's recipients, subject and
// lines, a check-in's what and finding, the fix on show), but not their labels, times or buttons; the
// sources behind Show more aren't read until shown. Another chat opened, or none, ends it; ⌘F
// again in the field switches to searching the chats, and back.
//
// The open chat is the reader's shell holding the Answer card's parts: Rename (its name becomes a
// field in place: Enter or leaving it saves, Esc keeps the old one), Archive or Unarchive, and
// Delete, whose toast's Undo keeps the chat (it's deleted once the toast goes). A run chat leads
// with its check-in's saved context and a button to the chat it came from; the chat it came from
// has a line where it ran and a button to the run. Opening a run chat whose result waits reads it.
//
// Esc with a chat open goes back to the pane with none (Alfred's day), as Esc leaves an open email
// for the Inbox's: a field, a menu or the rename field open takes it first, and in the follow-up
// field the first Esc leaves the field. Find in the chat ends first: in its field Esc ends it and
// leaves the field, and out of it the first Esc ends it. Arriving on the page leaves the caret where it was; New
// chat gives its field the keys.
//
// Both lists have the other lists' row cursor: J and K move it, the pointer takes it, Enter opens
// its row, and Esc with nothing open takes it away. On Chats, with a chat open that the list shows,
// J and K open the next and previous chat instead, as a click on its row would, the cursor with it
// and nothing past the list's end; with the open chat not listed (a search hides it) they move only
// the cursor. On Check-ins they move only the cursor, whatever is open. A row
// that leaves hands it to the row below, else the one above. On Chats, E deletes, A archives or
// unarchives and R renames (not an archived chat), on the open chat or else the row under the
// cursor; Rename from a row opens its chat with the name as a field. On Check-ins, H is Done on a
// Ready row, E deletes an Upcoming one (the open one's editor closing with it). Each key is a hint in
// its button's tip and in its row's right-click menu, which offers what the row's buttons and keys
// do. An action on a row that isn't the open chat leaves the open chat as it is.
//
// While the page shows, it claims every chat (search/alfred.ts), so Alfred's window steps aside;
// leaving it brings the window back on the chat last read here. Its ways in (`5`, the sidebar's row,
// All chats in the window) go to the page as it was left, as the Inbox's do: a chat left open there
// is open again, and otherwise none is, whatever tab the window has selected.
//
// Check-ins: Ready to read, Upcoming and Earlier. A ready row has Open conversation and Done (a
// reminder's, Ask again and Done, with no chat to open); an
// Upcoming row opens its editor in the right pane (what Alfred will check, its day and time, its
// chat, and the user's words); an Earlier row says how it closed. On the phone (PhoneAlfredPage.tsx)
// the same lists sit under the title menu.
import type {AccountOut, ChatRowOut, ChatsOut, CheckInOut, CheckInsOut, ConversationOut} from '@setpoint/shared';
import {useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import type {CSSProperties, MouseEvent as ReactMouseEvent, ReactNode} from 'react';
import {timeZone as zoneOf} from '../../api/auth.ts';
import {getCached, refresh, updateCached, useResource} from '../../api/client.ts';
import {openMessage} from '../../api/mail.ts';
import {archiveChat, CHECK_INS_PATH, chatsPath, conversationPath, deleteChat, readChat, renameChat} from '../../api/search.ts';
import {age, fullTimestamp} from '../../logic/format.ts';
import {askedWords, chatWordRuns, checkInChatName, closedLine, conditionLine, isReminder, pastDay, pastWhen} from '../../logic/alfredPage.ts';
import {segments} from '../../logic/search.ts';
import {scheduledWhen, snoozeWhen} from '../../logic/snooze.ts';
import {Icon} from '../../ui/Icon.tsx';
import {echoKey, isTyping, plainKey} from '../../ui/keys.ts';
import {closeFind, findState, useFindIn, useFindMark, useFindTarget} from '../search/find.ts';
import type {FieldSearch} from '../search/Search.tsx';
import {useAccounts} from '../accounts.ts';
import {useNow} from '../clock.ts';
import {useCompact, usePhone} from '../Phone.tsx';
import {PaneEdge} from '../Reader.tsx';
import {useReadingPaneWidth} from '../readingPane.ts';
import {currentRoute, navigate} from '../router.ts';
import {openContextMenu} from '../ContextMenu.tsx';
import type {MenuAction} from '../ContextMenu.tsx';
import {useKept} from '../keptPlace.ts';
import {keepCursor} from '../../logic/inbox.ts';
import type {Stop} from '../../logic/inbox.ts';
import {AnswerCard} from '../search/AnswerCard.tsx';
import {alfredOf, closeChatTab, dropChat, followChat, isTabOpen, newChat, openAsTab, openChat, setChatArchived, useAlfredChat, useAlfredPage, useAlfredTabs, usePageChat} from '../search/alfred.ts';
import {Account, Marked, SearchField} from '../search/Search.tsx';
import {LoadFailed} from '../states/Loading.tsx';
import {SearchSkeleton} from '../states/Skeletons.tsx';
import {showToast, toastFailure} from '../toast.ts';
import {AlfredDay, AlfredDayBlock} from './AlfredDay.tsx';
import {AskAgain} from './AskAgain.tsx';
import {CheckInEditor, removeCheckIn} from './CheckInEditor.tsx';
import {PhoneAlfredPage} from './PhoneAlfredPage.tsx';
import {askAgainCheckIn, chatRoute, hideChat, markDone, refreshChats, showChat, useHiddenChats} from './chats.ts';
import type {AlfredRoute} from './chats.ts';
import './alfred.css';

export function AlfredPage({route}: {route: AlfredRoute}) {
  useAlfredPage();
  const phone = usePhone();
  if (phone) return <PhoneAlfredPage route={route} />;
  return route.section === 'check-ins' ? <CheckInsSection route={route} /> : <ChatsSection route={route} />;
}

/** The search field's words, settled a moment after the last key so each keystroke doesn't ask. */
export function useSettled(text: string, ms = 200): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    if (!text.trim()) return;
    const timer = window.setTimeout(() => setSettled(text), ms);
    return () => window.clearTimeout(timer);
  }, [text, ms]);
  // An empty field is empty at once.
  return text.trim() ? settled : '';
}

/**
 * A list's row cursor, kept with the page's place (`name`), among `keys` (the rows in order, or null
 * while they load). As on the Inbox, when its row leaves it lands on the row that took its place:
 * the next one below, else the one above.
 */
function useRowCursor(name: string, keys: string[] | null): [string | null, (key: string | null) => void] {
  const [track, setTrack] = useKept<{keys: string[]; cursor: string | null}>(name, () => ({keys: keys ?? [], cursor: null}));
  let cursor = track.cursor;
  if (keys && track.keys.join('\n') !== keys.join('\n')) {
    cursor = keepCursor(asStops(track.keys), asStops(keys), track.cursor);
    setTrack({keys, cursor});
  }
  // The same from one drawing to the next, as useKept's own setter is.
  const [setCursor] = useState(() => (key: string | null) => setTrack(current => ({...current, cursor: key})));
  return [cursor !== null && keys?.includes(cursor) ? cursor : null, setCursor];
}
const asStops = (keys: string[]): Stop[] => keys.map(key => ({key, kind: 'row', group: 'all', id: 0}));

/** Enter on a focused button or link presses that, not the row under the cursor (a focused row is the cursor's). */
const pressesItself = (event: KeyboardEvent) => event.target instanceof Element && event.target.closest('button, a[href], [role="menuitem"]') !== null;

/**
 * Whether something open over the list or the chat has the keys: a popover (Ask again's choices, a
 * menu), focus on what opens one, or Change time's day and time in a check-in's card.
 */
const overPage = (event: KeyboardEvent) => (event.target instanceof Element && event.target.closest('.pop, [aria-expanded="true"]') !== null)
  || document.querySelector('.alf-page .pop, .alf-page .checkin-when') !== null;

/** The chats listed (Chats, Archived or a search's), less those whose delete is held. */
export function useChats(archived: boolean, query: string) {
  const settled = useSettled(query);
  const path = chatsPath({archived, q: settled});
  const load = {path, ...useResource<ChatsOut>(path)};
  const hidden = useHiddenChats();
  const chats = load.data?.chats.filter(chat => !hidden.has(chat.conversation_id));
  return {load, chats, archivedCount: load.data?.archived ?? 0, searching: settled.trim() !== '', settled};
}

function ChatsSection({route}: {route: AlfredRoute}) {
  const [query, setQuery] = useState('');
  // In the compact tier the pane covers the list, so with no chat open it comes only from New chat, as the Inbox's empty pane comes from its button.
  const compact = useCompact();
  const [composing, setComposing] = useState(false);
  if (composing && (route.open !== null || !compact)) setComposing(false);
  const {load, chats, archivedCount, searching, settled} = useChats(route.archived === true, query);
  const now = useNow();
  const zone = zoneOf();
  // The header's field (App's ⌘F takes it): the chats' search, or find in the open chat.
  const search: FieldSearch<never> = {
    chips: [], text: query, active: query !== '', setText: setQuery, removeChip: () => {}, clear: () => setQuery(''),
    // Enter leaves the words where they are: the list already shows what they found.
    settle: () => Promise.resolve(null),
    pending: query.trim() !== '' && !load.data,
  };
  // Esc with a chat open goes back to Alfred's day, as the Back button does, once find in it has
  // ended. On the window, so it hears the key after every document listener: whatever opened over
  // the chat (Change time's editor, a menu) takes it first.
  const open = route.open;
  const archivedList = route.archived === true;
  // The row cursor: J and K move it (with a listed chat open, opening the next or previous chat
  // under it), the pointer takes it, Enter opens its chat. A row that leaves
  // (deleted, archived) hands it to the row below, else the one above.
  const keys = chats?.map(chat => String(chat.conversation_id)) ?? null;
  const [cursorKey, setCursor] = useRowCursor('chat-cursor', keys);
  // Open as a tab: the server's list says so, or this device opened it just now (its ring at once).
  const tabs = useAlfredTabs();
  const isTab = (chat: ChatRowOut) => chat.tab || tabs.some(tab => tab.conversation === chat.conversation_id);
  const at = cursorKey === null ? null : Number(cursorKey);
  // A chat's route from the list, Archived's own for one archived there or found by search.
  const routeOf = (chat: ChatRowOut) => chatRoute(chat.conversation_id, chat.archived_at !== null && (archivedList || searching));
  /** A chat's name and archived state: its row's, else (the open chat, not listed) what its pane loaded. */
  const chatOf = (id: number) => {
    const row = chats?.find(chat => chat.conversation_id === id);
    if (row) return {name: row.name, archived: row.archived_at !== null, route: routeOf(row)};
    const loaded = getCached<ConversationOut>(conversationPath(id));
    return loaded ? {name: loaded.name, archived: loaded.archived_at !== null, route: chatRoute(id, loaded.archived_at !== null)} : null;
  };
  /** What a chat's tools do, for a row that may not be open: Rename opens it with its name as a field. */
  const actionsOn = (id: number) => {
    const chat = chatOf(id);
    if (!chat) return null;
    return {chat, ...chatActions(id, chat.name, chat.archived, open === id ? undefined : () => {
      navigate(chat.route);
      startRenaming(id);
    })};
  };
  // With a listed chat open, the next or previous chat opens, as its row's click does, and the
  // cursor goes with it (nothing past the list's end); else the cursor moves alone.
  const move = (delta: 1 | -1) => {
    if (!keys?.length) return;
    const opened = open === null ? -1 : keys.indexOf(String(open));
    if (opened >= 0) {
      const chat = chats?.[opened + delta];
      if (!chat) return;
      setCursor(String(chat.conversation_id));
      navigate(routeOf(chat));
      requestAnimationFrame(() => document.querySelector(`.alf-chats [data-id="${chat.conversation_id}"]`)?.scrollIntoView({block: 'nearest'}));
      return;
    }
    const index = cursorKey === null ? (delta > 0 ? -1 : keys.length) : keys.indexOf(cursorKey);
    const next = keys[Math.min(keys.length - 1, Math.max(0, index + delta))]!;
    setCursor(next);
    requestAnimationFrame(() => document.querySelector(`.alf-chats [data-id="${next}"]`)?.scrollIntoView({block: 'nearest'}));
  };
  // J, K, Enter and the chat's letters, on the open chat or else the row under the cursor; quiet
  // while a field, a menu or a popover has the keys.
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event) || event.defaultPrevented || overPage(event)) return;
      const run = (action: () => void, hint?: string) => {
        event.preventDefault();
        if (hint) echoKey(hint);
        action();
      };
      const target = open ?? at;
      const on = (hint: string, act: (actions: NonNullable<ReturnType<typeof actionsOn>>) => void) => {
        const actions = target === null ? null : actionsOn(target);
        if (actions) run(() => act(actions), open !== null ? hint : undefined);
      };
      if (plainKey(event, 'j')) run(() => move(1));
      else if (plainKey(event, 'k')) run(() => move(-1));
      else if (plainKey(event, 'Enter') && at !== null && !pressesItself(event)) {
        const chat = chatOf(at);
        if (chat) run(() => navigate(chat.route));
      } else if (plainKey(event, 'e')) on('e', actions => actions.remove());
      else if (plainKey(event, 'a')) on('a', actions => actions.archive());
      else if (plainKey(event, 'r')) on('r', actions => !actions.chat.archived && actions.rename());
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  // Esc: with a chat open, find in it ends first, then the chat closes for Alfred's day, as the Back
  // button does; with none open, the cursor goes. On the window, so it hears the key after every
  // document listener: whatever opened over the chat (Change time's editor, a menu) takes it first.
  const hasCursor = at !== null;
  useEffect(() => {
    if (open === null && !hasCursor) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTyping(event) || !plainKey(event, 'Escape')) return;
      event.preventDefault();
      if (open === null) return setCursor(null);
      if (findState().open) return closeFind();
      navigate({page: 'alfred', section: 'chats', open: null, ...(archivedList ? {archived: true} as const : {})});
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, archivedList, hasCursor, setCursor]);
  /**
   * A row's right-click: Open, Open in Alfred's window (not a tab already, nor archived), Rename (not
   * archived), Archive or Unarchive, and Delete. The cursor moves to it.
   */
  function onContextMenu(event: ReactMouseEvent) {
    const element = (event.target as Element).closest<HTMLElement>('.alf-chats .arow[data-id]');
    const id = element ? Number(element.dataset.id) : NaN;
    const row = chats?.find(chat => chat.conversation_id === id);
    const actions = element && row ? actionsOn(id) : null;
    if (!element || !row || !actions) return;
    const {archived} = actions.chat;
    const offered: MenuAction[] = [
      {id: 'open', group: 'open', label: 'Open', icon: 'forum', hint: '↵', run: () => navigate(actions.chat.route)},
      ...(archived || isTab(row) ? [] : [{id: 'window', group: 'open', label: 'Open in Alfred’s window', icon: 'pip', run: () => openAsTab(id, true)} satisfies MenuAction]),
      ...(archived ? [] : [{id: 'rename', group: 'act', label: 'Rename', icon: 'edit', hint: 'R', run: actions.rename} satisfies MenuAction]),
      {id: 'archive', group: 'act', label: archived ? 'Unarchive' : 'Archive', icon: archived ? 'unarchive' : 'archive', hint: 'A', run: actions.archive},
      {id: 'delete', group: 'act', label: 'Delete', icon: 'delete', hint: 'E', danger: true, run: actions.remove},
    ];
    if (openContextMenu(event, element, offered)) setCursor(String(id));
  }
  const title = route.archived ? 'Archived' : 'Chats';
  return (
    <>
      <header data-theme="night" className="hd">
        {route.archived && !searching && (
          <button className="ibtn" type="button" aria-label="Back to Chats" data-tip="Chats" onClick={() => navigate({page: 'alfred', section: 'chats', open: null})}><Icon name="arrow_back" /></button>
        )}
        <h1 className="hd-title">{searching ? 'Search chats' : title}</h1>
        <span className="grow" />
        <button className="btn" type="button" onClick={() => {
          navigate({page: 'alfred', section: 'chats', open: null});
          if (compact) setComposing(true);
          window.requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.alf-page .alf-ask input')?.focus());
        }}>New chat</button>
        <SearchField search={search} findable label="Search chats" unnamed="this chat" onEnter={() => {}} />
      </header>
      <div className="content alf-page">
        <section className="list alf-chats" aria-label={searching ? 'Chats found' : title} onContextMenu={onContextMenu}>
          {!chats ? (load.error && !load.data ? <LoadFailed what={title} loads={[load]} /> : <SearchSkeleton />) : chats.length === 0 ? (
            <div className="view-empty">
              <div className="ve-block">
                <p className="ve-head">{searching ? 'No chats with those words' : route.archived ? 'Nothing archived' : 'No chats yet'}</p>
              </div>
            </div>
          ) : chats.map(chat => (
            <ChatRow key={chat.conversation_id} chat={chat} open={chat.conversation_id === route.open} cur={chat.conversation_id === at} tab={isTab(chat)} now={now} timeZone={zone} query={settled}
              onPoint={() => setCursor(String(chat.conversation_id))} onOpen={() => navigate(routeOf(chat))} />
          ))}
          {chats && !route.archived && !searching && archivedCount > 0 && (
            <button className="alf-fold" type="button" onClick={() => navigate({page: 'alfred', section: 'chats', open: null, archived: true})}>
              Archived <span className="num">{archivedCount}</span><Icon name="chevron_right" size={16} />
            </button>
          )}
        </section>
        {(!compact || route.open !== null || composing) && <ChatPane route={route} onClose={() => setComposing(false)} />}
      </div>
    </>
  );
}

/**
 * A row of Chats: its name, a hand when Alfred waits mid-answer for the user's Allow or Deny (what
 * he wants to do in place of the last answer), the clock of a check-in waiting in it, a ring when it's open as a tab in
 * Alfred's window, its age, and its last answer (or what a search matched). A search's words are
 * highlighted in its name and what it matched, as the Inbox's results mark theirs.
 */
export function ChatRow({chat, open, cur = false, tab = chat.tab, now, timeZone, query, swipeKey, tray, onPoint, onOpen}: {
  chat: ChatRowOut; open: boolean; cur?: boolean; tab?: boolean; now: number; timeZone: string; query: string;
  // On the phone, its key for the list's swipes (phone/swipe.tsx) and the tray behind it while swiped.
  swipeKey?: string; tray?: ReactNode; onPoint?: () => void; onOpen: () => void;
}) {
  const searching = query.trim() !== '';
  const classes = ['arow', 'alf-chat', chat.ready && 'unread', cur && 'cur', open && 'open'].filter(Boolean).join(' ');
  return (
    <div className={classes} data-id={chat.conversation_id} data-swipe-key={swipeKey} role="button" tabIndex={0} aria-current={open || undefined}
      onMouseMove={() => !cur && onPoint?.()} onFocus={event => event.target === event.currentTarget && !cur && onPoint?.()} onClick={onOpen}
      // With a cursor (the desktop), the page's Enter opens the row under it, this one once focused.
      onKeyDown={onPoint ? undefined : event => event.key === 'Enter' && event.target === event.currentTarget && onOpen()}>
      {tray}
      <span className="ud" />
      <div className="l1">
        <span className="from">{searching ? <Marked parts={segments(chat.name, chatWordRuns(chat.name, query))} /> : chat.name}</span>
        {chat.paused && <span className="alf-asks" data-tip={chat.paused}><Icon name="back_hand" size={14} />Waiting for you</span>}
        {chat.waiting && <span className="alf-waiting num" data-tip={`Check-in ${fullTimestamp(chat.waiting, timeZone)}`}><Icon name="schedule" size={14} />{snoozeWhen(chat.waiting, now, timeZone)}</span>}
        {searching && chat.archived_at && <span className="tag">Archived</span>}
      </div>
      <div className="r1">{tab && <span className="alf-tab-ring" role="img" aria-label="Open as a tab" data-tip="Open in Alfred’s window" />}<span className="age" data-tip={fullTimestamp(chat.touched_at, timeZone)}>{age(chat.touched_at, now, timeZone)}</span></div>
      <div className="l2">{chat.match ? <Marked parts={segments(chat.match.text, chatWordRuns(chat.match.text, query))} /> : chat.paused ?? chat.last_answer ?? (chat.answering ? 'Alfred is answering…' : 'Couldn’t find that in your mail or calendar')}</div>
    </div>
  );
}

/** The pane: the open chat, a new one, or nothing open. */
function ChatPane({route, onClose}: {route: AlfredRoute; onClose: () => void}) {
  const width = useReadingPaneWidth();
  const style = {'--readingPane': `${width}px`} as CSSProperties;
  if (route.open === null) return <NewChatPane key={route.archived ? 'archived' : 'chats'} onClose={onClose} />;
  return <OpenChatPane conversationId={route.open} width={width} style={style} />;
}

/** The pane holding the open chat, which ⌘F's find runs over (search/find.ts). */
function OpenChatPane({conversationId, width, style}: {conversationId: number; width: number; style: CSSProperties}) {
  const pane = useRef<HTMLElement>(null);
  useFindIn(pane, '.chat-scroll');
  return (
    <section ref={pane} className="pane alf-pane" aria-label="Chat" style={style}>
      <PaneEdge width={width} />
      <OpenChat key={conversationId} conversationId={conversationId} />
    </section>
  );
}

/**
 * The pane with no chat open: Alfred's day (AlfredDay.tsx), whose field starts a new chat. Asked,
 * the pane is that chat as he answers, and once answered it's open by its id.
 */
function NewChatPane({onClose}: {onClose: () => void}) {
  const width = useReadingPaneWidth();
  // The chat's key is this component's own; the store makes the chat once it's mounted.
  const key = useId();
  useLayoutEffect(() => {
    newChat(key);
  }, [key]);
  const thread = useAlfredChat(key);
  const {byId: accounts} = useAccounts();
  const now = useNow(null);
  const asked = thread?.conversation ?? null;
  useEffect(() => {
    if (asked !== null) navigate(chatRoute(asked), {replace: true});
  }, [asked]);
  if (!thread) return null;
  const alfred = alfredOf(thread);
  if (!thread.turns.length && thread.waiting === null && !thread.error) return <AlfredDay onAsk={question => alfred.ask(question)} onClose={onClose} />;
  return (
    <section className="pane alf-pane" aria-label="New chat" style={{'--readingPane': `${width}px`} as CSSProperties}>
      <PaneEdge width={width} />
      <AnswerCard alfred={alfred} scoped={false} openId={null} accounts={accounts} now={now} timeZone={zoneOf()}
        pane={{head: <div className="rd-head"><h1 className="rd-subj">New chat</h1></div>}} onOpen={openEmail} />
    </section>
  );
}

/** New chat on the phone: an empty card whose first question starts it; once answered it opens as its own chat (`onAsked`). */
export function NewChatCard({phone = false, onAsked}: {phone?: boolean; onAsked: (conversationId: number) => void}) {
  // The chat's key is this component's own; the store makes the chat once it's mounted.
  const key = useId();
  useLayoutEffect(() => {
    newChat(key);
  }, [key]);
  const thread = useAlfredChat(key);
  const {byId: accounts} = useAccounts();
  const now = useNow(null);
  const asked = thread?.conversation ?? null;
  useEffect(() => {
    if (asked !== null) onAsked(asked);
  }, [asked, onAsked]);
  if (!thread) return null;
  const alfred = alfredOf(thread);
  if (!thread.turns.length && thread.waiting === null && !thread.error) return <AlfredDayBlock phone={phone} onAsk={question => alfred.ask(question)} />;
  return (
    <AnswerCard alfred={alfred} scoped={false} openId={null} accounts={accounts} now={now} timeZone={zoneOf()} sheet={phone}
      pane={{head: phone ? null : <div className="rd-head"><h1 className="rd-subj">New chat</h1></div>}} onOpen={openEmail} />
  );
}

const openEmail = (id: number) => {
  navigate({page: 'inbox', open: id});
  void openMessage(id).catch(toastFailure('Failed to mark read'));
};

/** The open chat: its tools, its name and links, its turns, and the follow-up field. */
export function OpenChat({conversationId, phone = false, onGone}: {conversationId: number; phone?: boolean; onGone?: () => void}) {
  // The page's chat: this one's thread, the window's own when it's the same conversation.
  useLayoutEffect(() => {
    openChat(conversationId);
  }, [conversationId]);
  const opened = usePageChat();
  const thread = opened?.conversation === conversationId ? opened : null;
  const path = conversationPath(conversationId);
  const meta = useResource<ConversationOut>(path);
  // Its thread follows the chat as read again (a question waiting on another screen, and its end).
  useEffect(() => {
    if (meta.data) followChat(conversationId, meta.data);
  }, [meta.data, conversationId]);
  const {byId: accounts} = useAccounts();
  const now = useNow(null);
  const zone = zoneOf();
  const checkIn = meta.data?.check_in ?? null;
  // A run chat whose result waits: opened, it's read.
  const ready = checkIn?.status === 'ready';
  useEffect(() => {
    if (ready) void readChat(conversationId).catch(() => {});
  }, [ready, conversationId]);
  // The thread's archived state follows the chat's, changed here or elsewhere.
  const archived = meta.data ? meta.data.archived_at !== null : null;
  useEffect(() => {
    if (archived !== null) setChatArchived(conversationId, archived);
  }, [archived, conversationId]);
  // On the desktop ⌘F searches it (the phone keeps its own sheet).
  useFindTarget(phone ? null : {id: conversationId, subject: meta.data?.name ?? ''});
  const gone = meta.error && !meta.data;
  useEffect(() => {
    if (gone) onGone?.();
  }, [gone, onGone]);
  if (gone) return <div className="pane-empty"><p className="ve-head">This chat is gone</p></div>;
  const name = meta.data?.name ?? null;
  const tools = <ChatTools conversationId={conversationId} name={name} archived={archived === true} phone={phone} />;
  const head = (
    <div className="rd-head">
      <ChatName conversationId={conversationId} name={name} phone={phone} />
      {meta.data?.archived_at && <span className="alf-archived">Archived {pastDayShort(meta.data.archived_at, now, zone)}, read-only</span>}
      <ChatLinks conversation={meta.data ?? null} />
    </div>
  );
  return (
    <>
      {!phone && tools}
      {thread && (
        <AnswerCard alfred={alfredOf(thread)} scoped={false} openId={null} accounts={accounts} now={now} timeZone={zone} sheet={phone}
          onOpen={openEmail}
          pane={{
            head,
            lead: checkIn ? <RunContext checkIn={checkIn} accounts={accounts} now={now} timeZone={zone} /> : undefined,
            ranLine: checkIn ? turnId => {
              const runs = checkIn.runs;
              const at = runs.findIndex(one => one.turn_id === turnId);
              // A chat whose runs weren't kept: its first turn was the run.
              const ran = at >= 0 ? runs[at]!.ran_at : !runs.length && turnId === meta.data?.turns[0]?.turn_id ? checkIn.ran_at : null;
              return ran ? <div className="alf-ran num"><Icon name="schedule" size={14} />{at > 0 ? 'Ran again' : 'Ran'} {pastWhen(ran, now, zone)}</div> : null;
            } : undefined,
            after: turnId => [
              ...(checkIn && turnId !== null && turnId === lastRun(checkIn, meta.data?.turns[0]?.turn_id) ? [<RunAgain key="again" checkIn={checkIn} path={path} phone={phone} now={now} timeZone={zone} />] : []),
              ...(meta.data?.ran ?? []).filter(one => one.after_turn_id === turnId).map(one => (
              <button key={one.check_in_id} type="button" className="alf-ran link num" onClick={() => navigate(chatRoute(one.run.conversation_id, one.run.archived))}>
                <Icon name="schedule" size={14} />Check-in ran {pastWhen(one.ran_at, now, zone)}<span className="sep">·</span><span className="ell">{one.run.name}</span><Icon name="chevron_right" size={14} />
              </button>
            )),
            ],
          }} />
      )}
    </>
  );
}

/** A run chat's latest run's turn: its last kept run, or (runs not kept) its first turn. */
const lastRun = (checkIn: CheckInOut, firstTurn: number | undefined) => checkIn.runs.at(-1)?.turn_id ?? firstTurn;

/**
 * Under a run chat's latest finding: Ask again once it has been read (it's read as the chat opens),
 * or, asked again, when it runs next. A run that couldn't check has none.
 */
function RunAgain({checkIn, path, phone, now, timeZone}: {checkIn: CheckInOut; path: string; phone: boolean; now: number; timeZone: string}) {
  if (checkIn.error) return null;
  // Asked again "only if it's not done", and its tasks were done: skipped for good, or on hold.
  if (checkIn.closed_as === 'skipped' || checkIn.held) {
    return <div className="alf-ran num"><Icon name="task_alt" size={14} />Skipped<span className="sep">·</span>{conditionLine(checkIn, now, timeZone)}</div>;
  }
  if (checkIn.status === 'upcoming') {
    return <div className="alf-ran num" data-tip={fullTimestamp(checkIn.due_at, timeZone)}><Icon name="schedule" size={14} />Asking again {scheduledWhen(checkIn.due_at, now, timeZone)}</div>;
  }
  return (
    <div className="alf-run-again">
      <AskAgain dueAt={checkIn.due_at} phone={phone} onPick={at => askAgainCheckIn(checkIn, at, path)} />
    </div>
  );
}

const pastDayShort = (at: string, now: number, timeZone: string) => {
  const line = closedLine({closed_as: 'done', closed_at: at, finding: null}, now, timeZone);
  return line.replace(/^Done /, '');
};

/** The chat's name, in place: Rename makes it a field (Enter or leaving saves, Esc keeps the old one). */
function ChatName({conversationId, name, phone}: {conversationId: number; name: string | null; phone: boolean}) {
  const editing = useRenaming(conversationId);
  // What's typed, once typing starts; until then the name as it is.
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? name ?? '';
  const input = useRef<HTMLInputElement>(null);
  // Once the field shows: Rename from a row opens a chat whose name may not have loaded yet.
  const named = name !== null;
  useLayoutEffect(() => {
    if (editing && named) window.requestAnimationFrame(() => input.current?.select());
  }, [editing, named]);
  // On the phone the sheet's top bar names it, and the field shows only while renaming.
  if (!editing && phone) return null;
  if (name === null) return <h1 className="rd-subj"><span className="sk-line" /></h1>;
  if (!editing) return <h1 className="rd-subj" data-find="">{name}</h1>;
  const save = () => {
    setRenaming(null);
    setTyped(null);
    const next = text.trim();
    if (!next || next === name) return;
    updateCached<ConversationOut>(conversationPath(conversationId), data => ({...data, name: next}));
    renameChat(conversationId, next).then(() => refreshChats(), (failure: Error) => {
      void refresh(conversationPath(conversationId));
      toastFailure('Failed to rename')(failure);
    });
  };
  return (
    <input ref={input} className="rd-subj alf-rename" aria-label="Chat name" value={text} maxLength={80} onChange={event => setTyped(event.target.value)}
      onBlur={save} onKeyDown={event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          save();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setRenaming(null);
          setTyped(null);
        }
      }} />
  );
}

// The chat whose name is being edited (only one at a time).
let renaming: number | null = null;
/** Rename from the phone's More: the chat's name becomes a field. */
export const startRenaming = (id: number) => setRenaming(id);
const renameListeners = new Set<() => void>();
function setRenaming(id: number | null) {
  renaming = id;
  renameListeners.forEach(listener => listener());
}
function useRenaming(id: number): boolean {
  const [on, setOn] = useState(renaming === id);
  useEffect(() => {
    const listener = () => setOn(renaming === id);
    renameListeners.add(listener);
    return () => void renameListeners.delete(listener);
  }, [id]);
  return on;
}

/** The chat's tools: Rename, Archive or Unarchive, and Delete (with Undo). */
function ChatTools({conversationId, name, archived, phone}: {conversationId: number; name: string | null; archived: boolean; phone: boolean}) {
  const actions = useChatActions(conversationId, name, archived);
  if (phone) return null;
  return (
    <div className="rd-tools">
      {/* Only in the compact tier, where the pane covers the list. */}
      <button className="ibtn rd-back" type="button" aria-label="Back to the list" data-tip="Back · Esc"
        onClick={() => navigate({page: 'alfred', section: 'chats', open: null, ...(archived ? {archived: true} as const : {})})}><Icon name="arrow_back" /></button>
      {!archived && <button className="tool" type="button" data-hint="r" data-tip="Rename · R" disabled={name === null} onClick={actions.rename}><Icon name="edit" /><span className="lbl">Rename</span></button>}
      <button className="tool" type="button" data-hint="a" data-tip={archived ? 'Unarchive · A' : 'Archive · A'} onClick={actions.archive}><Icon name={archived ? 'unarchive' : 'archive'} /><span className="lbl">{archived ? 'Unarchive' : 'Archive'}</span></button>
      <button className="tool trash" type="button" data-hint="e" data-tip="Delete · E" onClick={actions.remove}><Icon name="delete" /><span className="lbl">Delete</span></button>
    </div>
  );
}

/** What a chat's tools (and the phone's More) do. */
export function useChatActions(conversationId: number, name: string | null, archived: boolean, onRename?: () => void) {
  return chatActions(conversationId, name, archived, onRename);
}

/**
 * What a chat's tools, keys and menu do, on the open chat, any other row or a tab. Delete closes the
 * chat's tab at once, and its Undo opens it again. Delete on the open chat goes back to the list with
 * none open, and its Undo to the chat; on another row the open chat (or
 * none) stays as it is, on Delete and on its Undo.
 */
export function chatActions(conversationId: number, name: string | null, archived: boolean, onRename?: () => void) {
  return {
    rename: () => (onRename ? onRename() : setRenaming(conversationId)),
    archive: () => {
      const to = !archived;
      // Archiving closes its tab: Undo, or a refused archive, opens it again.
      const hadTab = to && isTabOpen(conversationId);
      setChatArchived(conversationId, to);
      updateCached<ConversationOut>(conversationPath(conversationId), data => ({...data, archived_at: to ? new Date().toISOString() : null}));
      archiveChat(conversationId, to).then(() => {
        refreshChats();
        void refresh(conversationPath(conversationId));
        showToast(to ? 'Archived' : 'Unarchived', {label: 'Undo', run: () => {
          void archiveChat(conversationId, !to).then(() => {
            setChatArchived(conversationId, !to);
            if (hadTab) openAsTab(conversationId);
            refreshChats();
            void refresh(conversationPath(conversationId));
          }, toastFailure(to ? 'Failed to unarchive' : 'Failed to archive'));
        }});
      }, (failure: Error) => {
        setChatArchived(conversationId, archived);
        if (hadTab) openAsTab(conversationId);
        void refresh(conversationPath(conversationId));
        toastFailure(to ? 'Failed to archive' : 'Failed to unarchive')(failure);
      });
    },
    remove: () => {
      // It leaves the list, and its tab closes, at once; it's deleted once the toast goes. Undo keeps
      // it, opening its tab again.
      const route = currentRoute();
      const wasOpen = route.page === 'alfred' && route.section === 'chats' && route.open === conversationId;
      hideChat(conversationId);
      const hadTab = closeChatTab(conversationId);
      let undone = false;
      const back = window.location.pathname;
      if (wasOpen) navigate({page: 'alfred', section: 'chats', open: null, ...(archived ? {archived: true} as const : {})});
      showToast(`Deleted ${name ?? 'chat'}`, {label: 'Undo', run: () => {
        undone = true;
        showChat(conversationId);
        if (hadTab) openAsTab(conversationId);
        if (wasOpen && window.location.pathname !== back) navigate(chatRoute(conversationId, archived));
      }}, null, () => {
        if (undone) return;
        dropChat(conversationId);
        deleteChat(conversationId).then(() => {
          showChat(conversationId);
          refreshChats();
          void refresh(CHECK_INS_PATH);
        }, (failure: Error) => {
          showChat(conversationId);
          if (hadTab) openAsTab(conversationId);
          toastFailure('Failed to delete')(failure);
        });
      });
    },
  };
}

/** A run chat's head links to the chat it came from; a source chat's to each chat its check-ins ran in. */
function ChatLinks({conversation}: {conversation: ConversationOut | null}) {
  if (!conversation) return null;
  const links = [
    ...(conversation.check_in?.chat ? [{id: conversation.check_in.chat.conversation_id, label: `From ${conversation.check_in.chat.name}`, archived: conversation.check_in.chat.archived}] : []),
    ...conversation.ran.map(one => ({id: one.run.conversation_id, label: one.run.name, archived: one.run.archived})),
  ];
  if (!links.length) return null;
  return (
    <div className="rd-acts">
      {links.map(link => (
        <button key={link.id} type="button" className="btn out" onClick={() => navigate(chatRoute(link.id, link.archived))}><Icon name="forum" size={16} />{link.label}</button>
      ))}
    </div>
  );
}

/** A run chat's lead: what the check-in saved (You asked, Checks, Note), and the emails it rests on. */
function RunContext({checkIn, accounts, now, timeZone}: {checkIn: CheckInOut; accounts: Map<number, AccountOut>; now: number; timeZone: string}) {
  // Find reads what the check-in saved, as it reads a question (search/find.ts).
  const mark = useFindMark();
  return (
    <>
      <div className="facts-card">
        <dl className="facts">
          <dt><Icon name="person" size={17} />You asked</dt>
          <dd><span data-find={mark}>{askedWords(checkIn)}</span> <span className="ink3">· {pastWhen(checkIn.asked_at, now, timeZone)}</span></dd>
          <dt><Icon name="schedule" size={17} />Checks</dt>
          <dd data-find={mark}>{checkIn.what}</dd>
          {/* One set with Check in on this may have no note: the user's own, written or not. */}
          {checkIn.note && <><dt><Icon name="edit_note" size={17} />Note</dt>
            <dd data-find={mark}>{checkIn.note}</dd></>}
        </dl>
      </div>
      {checkIn.sources.length > 0 && (
        <div className="srcs">
          {checkIn.sources.map(source => (
            <button key={source.message_id} type="button" className="src" onClick={() => openEmail(source.message_id)}>
              <span className="line">
                <span className="who" data-find={mark}>{source.organisation ?? source.from_name}</span>
                <span className="grow ell" data-find={mark}>{source.subject}</span>
              </span>
              <span className="ac"><Account account={accounts.get(source.account_id)} /></span>
              <span className="age num" data-tip={fullTimestamp(source.received_at, timeZone)}>{age(source.received_at, now, timeZone)}</span>
            </button>
          ))}
        </div>
      )}
      <div className="turn-sep" />
    </>
  );
}

// ---- Check-ins ----

const GROUPS = [['ready', 'Ready to read'], ['upcoming', 'Upcoming'], ['earlier', 'Earlier']] as const;

type CheckInGroup = typeof GROUPS[number][0];

function CheckInsSection({route}: {route: AlfredRoute}) {
  const load = {path: CHECK_INS_PATH, ...useResource<CheckInsOut>(CHECK_INS_PATH)};
  const now = useNow();
  const zone = zoneOf();
  const data = load.data;
  const open = data && route.open !== null ? data.upcoming.find(one => one.check_in_id === route.open) ?? null : null;
  const empty = data && !data.ready.length && !data.upcoming.length && !data.earlier.length;
  // The row cursor, by group and id: a Ready row marked Done moves to Earlier, and the cursor lands
  // on the row that took its place rather than following it.
  const listed = data ? GROUPS.flatMap(([group]) => data[group].map(checkIn => ({key: `${group}:${checkIn.check_in_id}`, group, checkIn}))) : null;
  const [at, setCursor] = useRowCursor('check-in-cursor', listed?.map(one => one.key) ?? null);
  const pointed = listed?.find(one => one.key === at) ?? null;
  const closeEditor = () => navigate({page: 'alfred', section: 'check-ins', open: null});
  const openChat = (chat: {conversation_id: number; archived: boolean} | null) => chat && navigate(chatRoute(chat.conversation_id, chat.archived));
  /** A row opened: an Upcoming one's editor, a Ready or Earlier one's conversation. */
  const openRow = (group: CheckInGroup, checkIn: CheckInOut) => (group === 'upcoming' ? navigate({page: 'alfred', section: 'check-ins', open: checkIn.check_in_id}) : openChat(checkIn.run));
  /** Delete on an Upcoming check-in, with Undo: its editor closes if it's the one open; another open one stays. */
  const remove = (checkIn: CheckInOut) => {
    removeCheckIn(checkIn);
    if (open?.check_in_id === checkIn.check_in_id) closeEditor();
  };
  const move = (delta: 1 | -1) => {
    if (!listed?.length) return;
    const index = at === null ? (delta > 0 ? -1 : listed.length) : listed.findIndex(one => one.key === at);
    const next = listed[Math.min(listed.length - 1, Math.max(0, index + delta))]!;
    setCursor(next.key);
    requestAnimationFrame(() => document.querySelector(`.alf-checkins [data-key="${next.key}"]`)?.scrollIntoView({block: 'nearest'}));
  };
  // J, K, Enter, and H and E on the open check-in (an Upcoming one's editor) or else the row under
  // the cursor; quiet while a field, a menu or the editor has the keys.
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event) || event.defaultPrevented || overPage(event)) return;
      if (event.target instanceof Element && event.target.closest('.alf-editor')) return;
      const run = (action: () => void, hint?: string) => {
        event.preventDefault();
        if (hint) echoKey(hint);
        action();
      };
      const target = open ? {group: 'upcoming' as const, checkIn: open} : pointed;
      if (plainKey(event, 'j')) run(() => move(1));
      else if (plainKey(event, 'k')) run(() => move(-1));
      else if (plainKey(event, 'Enter') && pointed && !pressesItself(event)) {
        if (pointed.group === 'upcoming' || pointed.checkIn.run) run(() => openRow(pointed.group, pointed.checkIn), pointed.group === 'ready' ? 'enter' : undefined);
      } else if (plainKey(event, 'h') && target?.group === 'ready') run(() => markDone(target.checkIn), 'h');
      else if (plainKey(event, 'e') && target?.group === 'upcoming') run(() => remove(target.checkIn), 'e');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  // Esc with nothing open takes the cursor away; the editor's own Esc closes it first.
  const hasCursor = at !== null;
  const editing = open !== null;
  useEffect(() => {
    if (editing || !hasCursor) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTyping(event) || !plainKey(event, 'Escape')) return;
      event.preventDefault();
      setCursor(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, hasCursor, setCursor]);
  /** A row's right-click, by its kind. The cursor moves to it. */
  function onContextMenu(event: ReactMouseEvent) {
    const element = (event.target as Element).closest<HTMLElement>('.alf-checkins .alf-ci[data-key]');
    const row = element ? listed?.find(one => one.key === element.dataset.key) : undefined;
    if (!element || !row) return;
    const {group, checkIn} = row;
    const chat = checkIn.chat ?? checkIn.run;
    const offered: MenuAction[] = group === 'ready' ? [
      ...(checkIn.run ? [{id: 'open', group: 'open', label: 'Open conversation', icon: 'forum', hint: '↵', run: () => openChat(checkIn.run)} satisfies MenuAction] : []),
      {id: 'done', group: 'act', label: 'Done', icon: 'check', hint: 'H', run: () => markDone(checkIn)},
    ] : group === 'upcoming' ? [
      {id: 'edit', group: 'open', label: 'Edit', icon: 'edit', hint: '↵', run: () => openRow(group, checkIn)},
      ...(chat ? [{id: 'chat', group: 'open', label: 'Open its chat', icon: 'forum', run: () => openChat(chat)} satisfies MenuAction] : []),
      {id: 'delete', group: 'act', label: 'Delete', icon: 'delete', hint: 'E', danger: true, run: () => remove(checkIn)},
    ] : checkIn.run ? [
      {id: 'open', group: 'open', label: 'Open conversation', icon: 'forum', hint: '↵', run: () => openChat(checkIn.run)},
    ] : [];
    if (openContextMenu(event, element, offered)) setCursor(row.key);
  }
  return (
    <>
      <header data-theme="night" className="hd"><h1 className="hd-title">Check-ins</h1></header>
      <div className="content alf-page">
        <section className="list alf-checkins" aria-label="Check-ins" onContextMenu={onContextMenu}>
          {!data ? (load.error ? <LoadFailed what="Check-ins" loads={[load]} /> : <SearchSkeleton />) : empty ? (
            <div className="view-empty"><div className="ve-block"><p className="ve-head">No check-ins</p><p className="ve-sub">Ask Alfred to check on something later, and it waits here.</p></div></div>
          ) : GROUPS.map(([group, label]) => data[group].length > 0 && (
            <div key={group} className="alf-group" role="group" aria-label={label}>
              <div className="gh">{label}{group !== 'earlier' && <span className="n">{data[group].length}</span>}</div>
              {data[group].map(checkIn => {
                const key = `${group}:${checkIn.check_in_id}`;
                return (
                  <CheckInRow key={checkIn.check_in_id} rowKey={key} checkIn={checkIn} open={checkIn.check_in_id === route.open} cur={key === at} now={now} timeZone={zone}
                    onPoint={() => setCursor(key)} onOpen={() => openRow(group, checkIn)} />
                );
              })}
            </div>
          ))}
        </section>
        {open && <CheckInEditor key={open.check_in_id} checkIn={open} onClose={closeEditor} />}
      </div>
    </>
  );
}

/**
 * A row of Check-ins, shaped as Jobs's Needs you: glyph, what he'll check with its chat's name, and
 * when. Under the cursor, a Ready row's buttons take their keys' presses (↵ and H).
 */
function CheckInRow({rowKey, checkIn, open, cur, now, timeZone, onPoint, onOpen}: {
  rowKey: string; checkIn: CheckInOut; open: boolean; cur: boolean; now: number; timeZone: string; onPoint: () => void; onOpen: () => void;
}) {
  const ready = checkIn.status === 'ready';
  const closed = checkIn.status === 'closed';
  const skipped = checkIn.held || checkIn.closed_as === 'skipped';
  // "Only if it's not done": the task it names, or that it's done.
  const condition = conditionLine(checkIn, now, timeZone);
  // A result to read names the chat it's in; the others, the chat they were set up in.
  const chatName = checkInChatName(checkIn);
  const when = ready && checkIn.ran_at ? `Ran ${pastWhen(checkIn.ran_at, now, timeZone)}`
    : closed ? pastDay(checkIn.closed_at ?? checkIn.ran_at ?? checkIn.due_at, now, timeZone)
      : snoozeWhen(checkIn.due_at, now, timeZone);
  const classes = ['alf-ci', ready && 'unread', closed && 'closed', checkIn.held && 'held', cur && 'cur', open && 'open'].filter(Boolean).join(' ');
  return (
    // Focused, it takes the cursor, and the page's Enter opens the row under it.
    <div className={classes} data-id={checkIn.check_in_id} data-key={rowKey} role="button" tabIndex={0} onMouseMove={() => !cur && onPoint()}
      onFocus={event => event.target === event.currentTarget && !cur && onPoint()} onClick={onOpen}>
      <span className="ud" />
      <span className="g"><Icon name={skipped ? 'task_alt' : closed ? 'check' : 'schedule'} size={18} /></span>
      <span className="l1">
        <span className="what">{checkIn.what}</span>
        {chatName && <span className="chat">{chatName}</span>}
      </span>
      <span className="when num" data-tip={fullTimestamp(checkIn.ran_at ?? checkIn.due_at, timeZone)}>{when}</span>
      {ready && (
        <span className="l2 acts" onClick={event => event.stopPropagation()}>
          <span className={checkIn.error ? 'finding failed' : 'finding'}>{checkIn.error ? `Couldn’t check: ${checkIn.error}` : isReminder(checkIn) ? 'Reminder' : checkIn.finding}</span>
          {isReminder(checkIn) && <AskAgain key={checkIn.check_in_id} dueAt={checkIn.due_at} small onPick={at => askAgainCheckIn(checkIn, at)} />}
          {checkIn.run && <button className="btn sm" type="button" data-hint={cur ? 'enter' : undefined} data-tip="Open conversation · ↵" onClick={() => navigate(chatRoute(checkIn.run!.conversation_id, checkIn.run!.archived))}>Open conversation</button>}
          <button className="btn out sm" type="button" data-hint={cur ? 'h' : undefined} data-tip="Done · H" onClick={() => markDone(checkIn)}><Icon name="check" size={16} />Done</button>
        </span>
      )}
      {closed && <span className="l2 how">{closedLine(checkIn, now, timeZone)}</span>}
      {checkIn.status === 'upcoming' && condition && <span className="l2 how">{checkIn.held ? `Skipped · ${condition}` : condition}</span>}
    </div>
  );
}

export function Empty({children}: {children: ReactNode}) {
  return <div className="view-empty"><div className="ve-block">{children}</div></div>;
}
