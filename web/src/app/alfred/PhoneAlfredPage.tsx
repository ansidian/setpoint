// Alfred's page on the phone, his tab: the title menu switches Chats and Check-ins, naming the one
// showing ("Chats ▾"). Chats has New chat and the full-width search row, its rows the phone's
// two-line rows. A chat opens full screen in the sheet, under its top bar (‹ Chats, its name, and
// More with Rename, Archive or Unarchive, and Delete), its field pinned at the foot. Rename makes
// the name a field at the top of the chat. An upcoming check-in opens its editor in the sheet, with
// Save in the top bar; a ready or earlier one opens its chat, whose ‹ Check-ins goes back there.
// A chat row swipes left (phone/swipe.tsx) for Archive, or Unarchive on an archived one, which a
// full swipe runs, and Delete, each with Undo in its toast; a search's rows swipe by their own state.
// Check-in rows don't swipe.
import {useState} from 'react';
import type {ReactNode} from 'react';
import type {CheckInsOut, ConversationOut} from '@setpoint/shared';
import {timeZone as zoneOf} from '../../api/auth.ts';
import {useResource} from '../../api/client.ts';
import {CHECK_INS_PATH, conversationPath} from '../../api/search.ts';
import {checkInChatName, closedLine, conditionLine, isReminder, pastDay, pastWhen} from '../../logic/alfredPage.ts';
import {snoozeWhen} from '../../logic/snooze.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useNow} from '../clock.ts';
import {TitleMenu} from '../phone/TitleMenu.tsx';
import {back, navigate, overList} from '../router.ts';
import {LoadFailed} from '../states/Loading.tsx';
import {SearchSkeleton} from '../states/Skeletons.tsx';
import {Sheet} from '../phone/Sheet.tsx';
import {useSwipes} from '../phone/swipe.tsx';
import type {SwipeAct} from '../phone/swipe.tsx';
import {ChatRow, NewChatCard, OpenChat, chatActions, startRenaming, useChatActions, useChats} from './AlfredPage.tsx';
import {CheckInEditor} from './CheckInEditor.tsx';
import {AskAgain} from './AskAgain.tsx';
import {askAgainCheckIn, chatRoute, markDone} from './chats.ts';
import type {AlfredRoute} from './chats.ts';

// A chat row's swipes, at the right edge: Archive or Unarchive, then Delete. Archive and Unarchive
// slide the row off where it leaves the list; in a search's results it stays, tagged or not.
const archiveSwipe = (leaves: boolean): SwipeAct => ({id: 'archive', label: 'Archive', icon: 'archive', tone: 'accent', leaves});
const unarchiveSwipe = (leaves: boolean): SwipeAct => ({id: 'archive', label: 'Unarchive', icon: 'unarchive', tone: 'accent', leaves});
const DELETE_SWIPE: SwipeAct = {id: 'delete', label: 'Delete', icon: 'delete', tone: 'alert', leaves: true};

export function PhoneAlfredPage({route}: {route: AlfredRoute}) {
  const title = route.section === 'check-ins' ? 'Check-ins' : route.archived ? 'Archived' : 'Chats';
  const rows = [
    {label: 'Chats', checked: route.section === 'chats' && !route.archived, onChoose: () => navigate({page: 'alfred', section: 'chats', open: null})},
    {label: 'Check-ins', checked: route.section === 'check-ins', onChoose: () => navigate({page: 'alfred', section: 'check-ins', open: null})},
    'divider' as const,
    {label: 'Archived', checked: route.section === 'chats' && route.archived === true, onChoose: () => navigate({page: 'alfred', section: 'chats', open: null, archived: true})},
  ];
  return route.section === 'check-ins'
    ? <PhoneCheckIns route={route} menu={<TitleMenu title={title} rows={rows} />} />
    : <PhoneChats route={route} menu={<TitleMenu title={title} rows={rows} />} />;
}

function PhoneChats({route, menu}: {route: AlfredRoute; menu: ReactNode}) {
  const [query, setQuery] = useState('');
  const {load, chats, archivedCount, searching, settled} = useChats(route.archived === true, query);
  const [creating, setCreating] = useState(false);
  const now = useNow();
  const zone = zoneOf();
  const listed = (key: string) => chats?.find(chat => String(chat.conversation_id) === key) ?? null;
  const swipes = useSwipes({
    enabled: true,
    acts: key => {
      const chat = listed(key);
      if (!chat) return null;
      const archived = chat.archived_at !== null;
      return {lead: [], trail: [archived ? unarchiveSwipe(!searching) : archiveSwipe(!searching), DELETE_SWIPE]};
    },
    run: (key, act) => {
      const chat = listed(key);
      if (!chat) return;
      const actions = chatActions(chat.conversation_id, chat.name, chat.archived_at !== null);
      if (act.id === 'archive') actions.archive();
      else actions.remove();
    },
  });
  return (
    <>
      <header data-theme="night" className="hd">
        {menu}
        <span className="grow" />
        <button className="ibtn ph-new" type="button" aria-label="New chat" onClick={() => setCreating(true)}><Icon name="add" size={20} /></button>
        <label className="search">
          <Icon name="search" size={16} />
          <input className="grow" aria-label="Search chats" placeholder="Search chats" value={query} onChange={event => setQuery(event.target.value)} />
          {query && <button className="search-clear" type="button" aria-label="Clear search" onClick={() => setQuery('')}><Icon name="close" size={16} /></button>}
        </label>
      </header>
      <div className="content alf-page">
        <section className="list alf-chats" aria-label={route.archived ? 'Archived' : 'Chats'} onScroll={swipes.close} {...swipes.handlers}>
          {!chats ? (load.error && !load.data ? <LoadFailed what="Chats" loads={[load]} /> : <SearchSkeleton />) : chats.length === 0 ? (
            <div className="view-empty"><div className="ve-block"><p className="ve-head">{searching ? 'No chats with those words' : route.archived ? 'Nothing archived' : 'No chats yet'}</p></div></div>
          ) : chats.map(chat => (
            <ChatRow key={chat.conversation_id} chat={chat} open={false} now={now} timeZone={zone} query={settled}
              swipeKey={String(chat.conversation_id)} tray={swipes.tray(String(chat.conversation_id))}
              onOpen={() => navigate(chatRoute(chat.conversation_id, chat.archived_at !== null && (route.archived === true || searching)))} />
          ))}
          {chats && !route.archived && !searching && archivedCount > 0 && (
            <button className="alf-fold" type="button" onClick={() => navigate({page: 'alfred', section: 'chats', open: null, archived: true})}>
              Archived <span className="num">{archivedCount}</span><Icon name="chevron_right" size={16} />
            </button>
          )}
        </section>
      </div>
      {route.open !== null && <PhoneChat conversationId={route.open} archivedList={route.archived === true} />}
      {creating && <PhoneNewChat onClose={() => setCreating(false)} />}
    </>
  );
}

/** A chat full screen: ‹ Chats (‹ Check-ins, opened from there), its name, and More. */
function PhoneChat({conversationId, archivedList}: {conversationId: number; archivedList: boolean}) {
  const {data} = useResource<ConversationOut>(conversationPath(conversationId));
  const archived = data?.archived_at != null;
  const actions = useChatActions(conversationId, data?.name ?? null, archived, () => startRenaming(conversationId));
  // Opened from Check-ins (PhoneCheckIns), its list is the history's entry under it.
  const fromCheckIns = overList();
  const close = () => (fromCheckIns ? void back() : navigate({page: 'alfred', section: 'chats', open: null, ...(archivedList ? {archived: true} as const : {})}));
  return (
    <Sheet title={data?.name ?? 'Chat'} back={fromCheckIns ? 'Check-ins' : archivedList ? 'Archived' : 'Chats'} onClose={close}
      menu={[
        ...(archived ? [] : [{label: 'Rename', icon: 'edit' as const, run: actions.rename}]),
        {label: archived ? 'Unarchive' : 'Archive', icon: archived ? 'unarchive' as const : 'archive' as const, run: actions.archive},
        {label: 'Delete', icon: 'delete' as const, danger: true, run: actions.remove},
      ]}>
      <div className="alf-phone-chat"><OpenChat conversationId={conversationId} phone /></div>
    </Sheet>
  );
}

/** New chat on the phone: the sheet on an empty field; answered, it becomes the chat open. */
function PhoneNewChat({onClose}: {onClose: () => void}) {
  return (
    <Sheet title="New chat" back="Chats" onClose={onClose}>
      <div className="alf-phone-chat"><NewChatCard phone onAsked={id => {
        onClose();
        navigate(chatRoute(id));
      }} /></div>
    </Sheet>
  );
}

function PhoneCheckIns({route, menu}: {route: AlfredRoute; menu: ReactNode}) {
  const load = {path: CHECK_INS_PATH, ...useResource<CheckInsOut>(CHECK_INS_PATH)};
  const now = useNow();
  const zone = zoneOf();
  const data = load.data;
  const open = data && route.open !== null ? data.upcoming.find(one => one.check_in_id === route.open) ?? null : null;
  // A check-in's chat opens over the list, so its ‹ Check-ins comes back here.
  const openChat = (chat: {conversation_id: number; archived: boolean}) => navigate(chatRoute(chat.conversation_id, chat.archived), {overList: true});
  const groups = data ? ([['ready', 'Ready to read'], ['upcoming', 'Upcoming'], ['earlier', 'Earlier']] as const).filter(([group]) => data[group].length) : [];
  return (
    <>
      <header data-theme="night" className="hd">{menu}</header>
      <div className="content alf-page">
        <section className="list alf-checkins" aria-label="Check-ins">
          {!data ? (load.error ? <LoadFailed what="Check-ins" loads={[load]} /> : <SearchSkeleton />) : !groups.length ? (
            <div className="view-empty"><div className="ve-block"><p className="ve-head">No check-ins</p></div></div>
          ) : groups.map(([group, label]) => (
            <div key={group} className="alf-group" role="group" aria-label={label}>
              <div className="gh">{label}{group !== 'earlier' && <span className="n">{data[group].length}</span>}</div>
              {data[group].map(checkIn => {
                const ready = checkIn.status === 'ready';
                const closed = checkIn.status === 'closed';
                const chat = checkInChatName(checkIn) ?? '';
                const condition = checkIn.status === 'upcoming' ? conditionLine(checkIn, now, zone) : null;
                return (
                  <div key={checkIn.check_in_id} className={['arow', 'alf-ci-ph', ready && 'unread', closed && 'closed', checkIn.held && 'held'].filter(Boolean).join(' ')} role="button" tabIndex={0}
                    onClick={() => (group === 'upcoming' ? navigate({page: 'alfred', section: 'check-ins', open: checkIn.check_in_id}) : checkIn.run && openChat(checkIn.run))}>
                    <span className="ud" />
                    <div className="l1"><span className="from">{checkIn.what}</span></div>
                    <div className="r1"><span className="age num">{ready && checkIn.ran_at ? pastWhen(checkIn.ran_at, now, zone) : closed ? pastDay(checkIn.closed_at ?? checkIn.due_at, now, zone) : snoozeWhen(checkIn.due_at, now, zone)}</span></div>
                    <div className="l2">
                      {ready ? isReminder(checkIn) ? 'Reminder' : <>{checkIn.error ? `Couldn’t check: ${checkIn.error}` : checkIn.finding} <span className="ink3">· {chat}</span></>
                        : closed ? <span className="alf-how"><Icon name={checkIn.closed_as === 'skipped' ? 'task_alt' : 'check'} size={14} />{closedLine(checkIn, now, zone)}{chat && ` · ${chat}`}</span>
                          : condition ? <span className="alf-how">{checkIn.held && <Icon name="task_alt" size={14} />}{checkIn.held ? `Skipped · ${condition}` : condition}{chat && ` · ${chat}`}</span>
                            : chat}
                    </div>
                    {ready && (
                      <div className="l3 alf-ph-acts" onClick={event => event.stopPropagation()}>
                        {checkIn.run && <button className="btn" type="button" onClick={() => openChat(checkIn.run!)}>Open conversation</button>}
                        {isReminder(checkIn) && <AskAgain dueAt={checkIn.due_at} phone onPick={at => askAgainCheckIn(checkIn, at)} />}
                        <button className="btn out" type="button" onClick={() => markDone(checkIn)}><Icon name="check" size={17} />Done</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      </div>
      {open && <CheckInEditor key={open.check_in_id} checkIn={open} sheet onClose={() => navigate({page: 'alfred', section: 'check-ins', open: null})} />}
    </>
  );
}
