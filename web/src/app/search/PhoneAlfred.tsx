// Alfred on the phone, which has no windows: an always-on button above the tab bar, at the right.
// With no conversation it's a round sparkle that opens the sheet on an empty question field, focused,
// the question carrying the page under it (logic/search.ts › pageContext); Back on that empty sheet
// leaves no conversation behind. The open conversation, when no place on screen shows it
// inline (search/alfred.ts), waits as a small pill in its place. A tap opens it in the
// full-screen sheet, the same Answer card under the sheet's top bar, where a follow-up continues it.
// Back folds the sheet to the pill again, and the pill's × closes the conversation for good. An
// email's row opens it in the phone's reader and an item's row its detail on the Agenda, over the
// sheet: their Back, the system's too, comes back to it. The pill keeps out of the reader's and the detail's way: it shows
// only over a page with its tab bar. Neither shows while Select's bar has the tabs' place, or on
// Settings, whose switches sit at the right where they'd be, or on Alfred's tab, which is his page.
// The sheet's More holds All chats, his page on the chat open.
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
import {alfredOf, closeAlfred, scopedEmail, startAlfred, useAlfredClaimed, useAlfredThread, useAlfredWindowed} from './alfred.ts';
import {AnswerCard, answerItemRoute} from './AnswerCard.tsx';
import './search.css';

// Where the sheet's Back goes: the page under it.
const PAGE_NAMES: Partial<Record<Route['page'], string>> = {inbox: 'Inbox', sent: 'Sent', drafts: 'Drafts', snoozed: 'Snoozed', calendar: 'Agenda', news: 'News', settings: 'Settings'};
// Alfred's tab is his page: the button and the pill keep off it.

export function PhoneAlfred({route}: {route: Route}) {
  const thread = useAlfredThread();
  const windowed = useAlfredWindowed();
  const now = useNow(null);
  const {byId: accounts} = useAccounts();
  const claimed = useAlfredClaimed();
  // The sheet is an entry in the history of its own (router.ts): the system's Back folds it, and
  // comes back to it from the email or item one of its rows opened. Shown inline, it isn't here.
  const sheetEntry = useAlfredSheet();
  const open = sheetEntry && windowed;
  const selecting = useSelectBar() !== null && route.page === 'inbox';
  // Leaving the sheet (its Back or the system's) on a thread never asked anything leaves none: the
  // round button comes back.
  const wasOpen = useRef(false);
  useEffect(() => {
    const left = wasOpen.current && !sheetEntry;
    wasOpen.current = sheetEntry;
    if (left && thread && !thread.turns.length && thread.waiting === null && !thread.restoring) closeAlfred();
  }, [sheetEntry, thread]);
  // Shown inline (Inbox search), the thread is there, not here.
  if (claimed) return null;
  if (open && thread) {
    return (
      <Sheet title="Alfred" back={PAGE_NAMES[route.page] ?? 'Back'} onClose={() => void historyBack()}
        menu={[{label: 'All chats', icon: 'forum', run: () => {
          const conversation = thread.conversation;
          void historyBack().then(() => navigate(conversation !== null ? {page: 'alfred', section: 'chats', open: conversation} : {page: 'alfred', section: 'chats', open: null}));
        }}]}>
        <AnswerCard alfred={alfredOf(thread)} scoped={scopedEmail(thread.origin) !== null} openId={null} accounts={accounts} now={now} timeZone={timeZone()} sheet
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
  // Over the reader or an item's detail the tab bar is out of sight, and so is the pill; while
  // picking emails or changing settings it's an unrelated action over their rows.
  const covered = ((route.page === 'inbox' || route.page === 'sent' || route.page === 'snoozed') && route.open !== null) || (route.page === 'calendar' && route.item !== null)
    || selecting || route.page === 'settings' || route.page === 'alfred';
  if (covered) return null;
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
      <button className="alf-pill-open" type="button" aria-label="Open Alfred" onClick={openAlfredSheet}>
        <Icon name="auto_awesome" size={16} alfred />Alfred
      </button>
      <button className="alf-pill-x" type="button" aria-label="Close Alfred" onClick={closeAlfred}><Icon name="close" size={16} /></button>
    </div>
  );
}
