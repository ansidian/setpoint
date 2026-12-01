// Alfred on the phone, which has no windows: an always-on button above the tab bar, at the right.
// With no chat open it's a round sparkle that opens the sheet on a new tab with an empty question
// field, focused, the question carrying the page under it (logic/search.ts › pageContext); Back on
// that empty sheet closes the tab again. With chats open (the same tabs as every device's,
// search/alfred.ts), the selected one, when no place on screen shows it inline, waits as a small pill
// in its place, with how many are open when there's more than one. A tap opens it in the full-screen
// sheet, the same Answer card under the sheet's top bar, where a follow-up continues it. The sheet
// shows one chat: its title, "Alfred ▾", lists the open chats, the selected one checked, with New
// chat at the top (the empty tab, which isn't listed apart), a × to close each, and All chats, his page on the chat selected. Back folds the
// sheet to the pill again, and the pill's × closes the selected chat's tab (the chat stays). An
// email's row opens it in the phone's reader and an item's row its detail on the Agenda, over the
// sheet: their Back, the system's too, comes back to it. The pill keeps out of the reader's and the detail's way: it shows
// only over a page with its tab bar. Neither shows while Select's bar has the tabs' place, or on
// Settings, whose switches sit at the right where they'd be, or on Alfred's tab, which is his page.
// A check-in's result waiting to be read grows the pill into its card (CheckInBand.tsx), over every
// tab, Alfred's too (Settings still keeps it off).
import {useEffect, useRef} from 'react';
import {timeZone} from '../../api/auth.ts';
import {openMessage} from '../../api/mail.ts';
import type {Route} from '../../logic/route.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useAccounts} from '../accounts.ts';
import {useNow} from '../clock.ts';
import {Sheet} from '../phone/Sheet.tsx';
import {useSelectBar} from '../phone/selectBar.tsx';
import {back as historyBack, navigate, openAlfredSheet, useAlfredSheet} from '../router.ts';
import {toastFailure} from '../toast.ts';
import {pageContext} from '../../logic/search.ts';
import {TitleMenu} from '../phone/TitleMenu.tsx';
import type {TitleMenuRow} from '../phone/TitleMenu.tsx';
import {alfredOf, closeAlfred, closeTab, newTab, scopedEmail, selectTab, startAlfred, useAlfredClaimed, useAlfredPilled, useAlfredTabs, useAlfredThread, useSelectedTab, useTabsListed} from './alfred.ts';
import {AnswerCard, answerItemRoute} from './AnswerCard.tsx';
import {PhoneCheckInCard, useWaitingResult} from '../alfred/CheckInBand.tsx';
import './search.css';

// Where the sheet's Back goes: the page under it.
const PAGE_NAMES: Partial<Record<Route['page'], string>> = {inbox: 'Inbox', sent: 'Sent', drafts: 'Drafts', snoozed: 'Snoozed', calendar: 'Agenda', news: 'News', settings: 'Settings'};
// Alfred's tab is his page: the button and the pill keep off it.

export function PhoneAlfred({route}: {route: Route}) {
  const thread = useAlfredThread();
  // The phone has no window to put away: the selected tab waits for the pill wherever no place shows it.
  const windowed = useAlfredPilled();
  const now = useNow(null);
  const {byId: accounts} = useAccounts();
  const claimed = useAlfredClaimed();
  const tabs = useAlfredTabs();
  const selected = useSelectedTab();
  const listedTabs = useTabsListed();
  // The sheet is an entry in the history of its own (router.ts): the system's Back folds it, and
  // comes back to it from the email or item one of its rows opened. Shown inline, it isn't here.
  const sheetEntry = useAlfredSheet();
  const open = sheetEntry && windowed;
  const selecting = useSelectBar() !== null && route.page === 'inbox';
  // A check-in's result waiting to be read: the pill grows into its card.
  const waiting = useWaitingResult(route);
  // Leaving the sheet (its Back or the system's) on a thread never asked anything leaves none: the
  // round button comes back.
  const wasOpen = useRef(false);
  useEffect(() => {
    const left = wasOpen.current && !sheetEntry;
    wasOpen.current = sheetEntry;
    if (left && thread && !thread.turns.length && thread.waiting === null && !thread.restoring) closeAlfred();
  }, [sheetEntry, thread]);
  // The last tab closed from the sheet's menu: the sheet goes with it. Only a close does: before the
  // server's tabs come (a reload with the sheet showing) there are none yet either.
  const hadTabs = useRef(tabs.length);
  useEffect(() => {
    const closedLast = hadTabs.current > 0 && !tabs.length;
    hadTabs.current = tabs.length;
    if (sheetEntry && closedLast) void historyBack();
  }, [sheetEntry, tabs.length]);
  if (!claimed && open && thread) {
    const rows: TitleMenuRow[] = [
      {label: 'New chat', command: true, onChoose: newTab},
      'divider',
      // The empty tab is New chat's: it isn't listed as a chat of its own.
      ...tabs.filter(tab => !tab.empty).map(tab => ({key: tab.key, label: tab.name, checked: tab.key === selected, onChoose: () => selectTab(tab.key), close: {label: `Close ${tab.name}`, run: () => closeTab(tab.key)}})),
      'divider',
      {label: 'All chats', command: true, onChoose: () => {
        const conversation = thread.conversation;
        void historyBack().then(() => navigate({page: 'alfred', section: 'chats', open: conversation}));
      }},
    ];
    return (
      <Sheet title="Alfred" titleMenu={<TitleMenu title="Alfred" rows={rows} />} back={PAGE_NAMES[route.page] ?? 'Back'} onClose={() => void historyBack()}>
        <AnswerCard key={thread.key} alfred={alfredOf(thread)} scoped={scopedEmail(thread.origin) !== null} openId={null} accounts={accounts} now={now} timeZone={timeZone()} sheet
          focusField={!thread.turns.length && thread.waiting === null}
          onOpen={id => {
            navigate({page: 'inbox', open: id}, {overList: true, fromAlfred: true});
            void openMessage(id).catch(toastFailure('Failed to mark read'));
          }}
          onItem={item => {
            navigate(answerItemRoute(item), {fromAlfred: true});
          }} />
      </Sheet>
    );
  }
  // A result waiting to be read takes the pill's place on every tab, until Done or Open
  // conversation: only the reader, an item's detail, a chat or editor open full screen on Alfred's
  // tab, and Select's bar (in the tab bar's place) keep it out of sight, and Settings, where it
  // would lie over the switches as the pill would. A sheet over it covers it.
  const sheetOver = ((route.page === 'inbox' || route.page === 'sent' || route.page === 'snoozed') && route.open !== null) || (route.page === 'calendar' && route.item !== null)
    || (route.page === 'alfred' && route.open !== null) || route.page === 'settings' || selecting;
  if (waiting && !sheetOver) return <PhoneCheckInCard waiting={waiting} />;
  // Shown inline (Inbox search), the thread is there, not here.
  if (claimed) return null;
  // Over the reader or an item's detail the tab bar is out of sight, and so is the pill; while
  // picking emails or changing settings it's an unrelated action over their rows.
  const covered = ((route.page === 'inbox' || route.page === 'sent' || route.page === 'snoozed') && route.open !== null) || (route.page === 'calendar' && route.item !== null)
    || selecting || route.page === 'settings' || route.page === 'alfred';
  if (covered) return null;
  // Until the server's tabs come, it can't say whether a chat is open: neither shows yet.
  if (!listedTabs) return null;
  if (!thread) {
    return (
      <button className="alf-fab" type="button" aria-label="Ask Alfred" onClick={() => {
        startAlfred({kind: 'page', context: pageContext(route)});
        openAlfredSheet();
      }}><Icon name="auto_awesome" size={20} alfred /></button>
    );
  }
  return (
    <div className={thread.waiting !== null ? 'alf-pill asking' : 'alf-pill'}>
      <button className="alf-pill-open" type="button" aria-label={tabs.length > 1 ? `Open Alfred, ${tabs.length} chats open` : 'Open Alfred'} onClick={openAlfredSheet}>
        <Icon name="auto_awesome" size={16} alfred />Alfred
        {tabs.length > 1 && <span className="alf-pill-n num">{tabs.length}</span>}
      </button>
      <button className="alf-pill-x" type="button" aria-label="Close this chat" onClick={closeAlfred}><Icon name="close" size={16} /></button>
    </div>
  );
}
