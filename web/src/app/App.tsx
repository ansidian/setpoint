// The shell: the sidebar, then the page under its header. The offline pill sits over the page while
// Setpoint's live stream is down. The one toast (ToastPill.tsx) sits above it all, Settings included.
// The keys that work everywhere: `1` Inbox, `2` Calendar, `3` News, ⌘F search (first the open
// email on the Inbox, Sent and Snoozed, and the open chat on Alfred's page, search/find.ts), ⌘K the
// palette, ⌘, Settings, ⌘J Light or Night, `4` Jobs while it's on (jobs/, a wiring point), `5` Alfred's page,
// and `` ` `` to open or fold the sidebar from 1100 px (sidebarRail.ts). Settings is a modal over
// the page, not in the address bar: /settings/<page> opens it over the Inbox. Below 640 px the
// phone's shell (Phone.tsx) takes the sidebar's place and Calendar is the agenda. Settings is a page
// there (settings/PhoneSettings.tsx) and the composer opens in a full-screen sheet. Sent, Drafts and
// Snoozed are the phone's too, from the Inbox's title menu; ⌘K, Jobs and Scheduled stay on the
// desktop (their addresses open the Inbox). Alfred's window is the phone's pill and sheet
// (PhoneAlfred.tsx). A check-in's result waiting to be read is a band in the frame above every
// page's cards on the desktop, and the card Alfred's pill grows into on the phone (CheckInBand.tsx).
// On the desktop every arrival (a
// load, a return to the tab) with an overdue task opens on its banner (OverdueBanner.tsx), over
// everything but the toast.
import {useEffect} from 'react';
import {useDown, useOfflineSince} from '../api/live.ts';
import {connectFailed, connectNote} from '../logic/settings.ts';
import {isTyping, plainKey} from '../ui/keys.ts';
import {CalendarPage} from './calendar/CalendarPage.tsx';
import {Agenda} from './calendar/Agenda.tsx';
import {InboxPage} from './InboxPage.tsx';
import {KeptPlace} from './keptPlace.ts';
import {SentPage} from './SentPage.tsx';
import {goToJobs, jobsMailSlots, JobsPage} from './jobs/index.ts';
import {NewsPage} from './news/NewsPage.tsx';
import {ContextMenu} from './ContextMenu.tsx';
import {Palette} from './palette/Palette.tsx';
import {isPhone, PhoneTabs, usePhone} from './Phone.tsx';
import {CheckInSheetHost} from './alfred/CheckInSheet.tsx';
import {PhoneSheets} from './phone/EditorSheet.tsx';
import {usePhoneKeyboard} from './phone/keyboard.ts';
import {currentRoute, goTo, navigate, useRoute} from './router.ts';
import {selectSearch, takesSearch} from './search/Search.tsx';
import {findState, dimScope, useFind} from './search/find.ts';
import {findableOpen, findScope} from '../logic/find.ts';
import {PhoneSettings} from './settings/PhoneSettings.tsx';
import {Settings} from './settings/Settings.tsx';
import {openSettings} from './settings/store.ts';
import {Sidebar} from './Sidebar.tsx';
import {toggleSidebar, useRail} from './sidebarRail.ts';
import {OverdueArrival} from './OverdueBanner.tsx';
import {ReleaseLine} from './ReleaseLine.tsx';
import {OfflinePill} from './states/States.tsx';
import {Tip} from './Tip.tsx';
import {flipTheme} from './theme.ts';
import {toInbox} from './toInbox.ts';
import {fillMailSlots} from './slots.tsx';
import {showToast} from './toast.ts';
import {ToastPill} from './ToastPill.tsx';
import {HomeScreenTip} from './HomeScreenTip.tsx';
import {ComposerRoot, ComposerWindows, SendWatch} from './compose/Composer.tsx';
import {AlfredWindow} from './search/AlfredWindow.tsx';
import {PhoneAlfred} from './search/PhoneAlfred.tsx';
import {useServerTabs} from './search/alfred.ts';
import {DraftsPage} from './compose/DraftsPage.tsx';
import {AlfredPage} from './alfred/AlfredPage.tsx';
import {CheckInBand} from './alfred/CheckInBand.tsx';
import {SnoozedPage} from './SnoozedPage.tsx';
import {ScheduledPage} from './compose/ScheduledPage.tsx';

// Jobs fills mail's slots: the reader's JD chip and Applied before, before Setpoint first draws.
fillMailSlots(jobsMailSlots);

/** `arrive`: it follows Setpoint's mark at the start, and fades in. */
export function App({arrive = false}: {arrive?: boolean}) {
  const route = useRoute();
  const offline = useOfflineSince() !== null;
  // From the moment the stream drops, before the pill: what would change something takes no pointer.
  const down = useDown();
  const phone = usePhone();
  usePhoneKeyboard(phone);
  const rail = useRail();
  // A mail page's focused field dims what's outside its scope (styles.css › Find's dim).
  const dim = dimScope(useFind());

  // Alfred's tabs, the same on every device (search/alfred.ts).
  useServerTabs();

  // An address for a Settings page opens the modal over the Inbox (Settings' own on Accounts), and the address becomes the Inbox's.
  const settingsLink = route.page === 'settings' && !phone ? route.section ?? 'accounts' : null;
  useEffect(() => {
    if (!settingsLink) return;
    // Back from Google's or Todoist's consent: say how it went.
    const note = connectNote(window.location.search);
    if (note) showToast(note, null, connectFailed(window.location.search) ? 'failed' : null);
    openSettings(settingsLink);
    navigate(toInbox(), {replace: true});
  }, [settingsLink]);

  // Below 640 px Jobs and Scheduled aren't in the navigation: their addresses open the Inbox.
  const phoneElsewhere = phone && (route.page === 'jobs' || route.page === 'scheduled');
  useEffect(() => {
    if (phoneElsewhere) navigate(toInbox(), {replace: true});
  }, [phoneElsewhere]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === ',' && !isPhone()) {
        event.preventDefault();
        openSettings('accounts');
        return;
      }
      // ⌘J switches Light and Night, from a field too. On System it does nothing. In a composer it's
      // help me write's, which takes it first.
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'j' && !event.defaultPrevented) {
        event.preventDefault();
        flipTheme();
        return;
      }
      // ⌘F focuses the header's search, even from another field. It selects the query the search
      // holds, so typing replaces it. With an email open on a mail page, or a chat on Alfred's page,
      // it searches that instead, and again in the field switches between the two (the phone's
      // field has only the email). Held, it switches once.
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        const here = currentRoute();
        const scope = findScope(here.page, findableOpen(here), isPhone() ? null : dimScope(findState()));
        if (event.repeat ? takesSearch(scope) : selectSearch(scope)) event.preventDefault();
        return;
      }
      if (isTyping(event) || event.defaultPrevented) return;
      // 1 goes to the Inbox from another page. On the Inbox, U goes to the next unread email.
      // Each goes to its page's kept place, or from the page itself to its fresh start (router.ts › goTo).
      if (plainKey(event, '1') && currentRoute().page !== 'inbox') {
        event.preventDefault();
        goTo('inbox');
      } else if (plainKey(event, '2')) {
        event.preventDefault();
        goTo('calendar');
      } else if (plainKey(event, '3') && !isPhone()) {
        event.preventDefault();
        goTo('news');
      } else if (plainKey(event, '4') && !isPhone()) {
        if (goToJobs()) event.preventDefault();
      } else if (plainKey(event, '5') && !isPhone()) {
        event.preventDefault();
        goTo('alfred');
      } else if (plainKey(event, '`') && !isPhone() && toggleSidebar()) {
        event.preventDefault();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className={['app', arrive && 'boot-after', rail && !phone && 'rail'].filter(Boolean).join(' ')} data-dim={dim ?? undefined}>
      {!phone && <Sidebar route={route} />}
      <main className={['main', offline && 'offline', down && 'down'].filter(Boolean).join(' ')}>
        <KeptPlace page={route.page}>
        {route.page === 'inbox' ? <InboxPage route={route} />
          : route.page === 'sent' ? <SentPage route={route} />
          : route.page === 'drafts' ? <DraftsPage route={route} />
          : route.page === 'snoozed' ? <SnoozedPage route={route} />
          : route.page === 'scheduled' ? (phone ? null : <ScheduledPage route={route} />)
          : route.page === 'calendar' ? (phone ? <Agenda route={route} /> : <CalendarPage route={route} />)
            : route.page === 'news' ? <NewsPage route={route} />
              : route.page === 'jobs' ? (phone ? null : <JobsPage route={route} />)
              : route.page === 'alfred' ? <AlfredPage route={route} />
              : phone ? <PhoneSettings page={route.section} /> : null}
        </KeptPlace>
        {/* A check-in's result waiting to be read: the band between the header and the cards (on the phone, PhoneAlfred's card). */}
        {!phone && <CheckInBand route={route} />}
        {!phone && <ComposerWindows />}
        {phone ? <PhoneAlfred route={route} /> : <AlfredWindow />}
        {phone && <PhoneSheets />}
        <OfflinePill />
        <ReleaseLine />
        <CheckInSheetHost />
        <ToastPill />
        <HomeScreenTip />
      </main>
      {phone ? <PhoneTabs route={route} /> : (
        <>
          <Settings />
          <Palette />
          <ContextMenu />
          <Tip />
          <OverdueArrival />
        </>
      )}
      {/* The composers, on the phone too, where each puts up its own sheet. */}
      <SendWatch />
      <ComposerRoot />
    </div>
  );
}
