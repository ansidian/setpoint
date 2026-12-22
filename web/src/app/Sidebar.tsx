// The sidebar holds the mark and Setpoint, then Inbox with the red unread badge (its only count) and
// Sent under it, a smaller, indented row with no count and no account rows: Sent's accounts are in
// its own header. Drafts sits under Sent, as small, only while a draft waits, with its count, and
// Snoozed under it only while an email is snoozed, with its count, then Scheduled only while an email waits to send later,
// with its count (Drafts counts the others). Then come Calendar, News with no count ever, and Jobs while it's on
// (jobs/, a wiring point), then Alfred with Chats and Check-ins under him. Then the page's section: Today, under the mini-month on Calendar.
// Settings is pinned to the bottom.
//
// Folded it's a 56 px rail: the mark, then Inbox, Calendar, News, Jobs and Settings as icons, each
// named in its tooltip, with the unread badge on Inbox. Inbox is mail's one icon there, lit on Sent
// too (and on Drafts, Snoozed and Scheduled), and Sent shows again when the sidebar opens or peeks. The page's section gives way to the next-up
// slot (TodayBlock's). It is always the rail from 640 to 1099 px (the
// compact tier). From 1100 it starts as the rail below 1600 px, and `` ` `` or a click on its edge
// opens and folds it, kept by this browser (sidebarRail.ts). The pointer resting on the rail brings
// the whole sidebar out over the page until it leaves.
import type {CheckInsOut, DraftsOut, MailCountsOut, SnoozedOut} from '@setpoint/shared';
import {useEffect, useRef, useState} from 'react';
import type {CSSProperties, MouseEvent, PointerEvent as ReactPointerEvent, ReactNode} from 'react';
import {useResource} from '../api/client.ts';
import {DRAFTS_PATH} from '../api/drafts.ts';
import {COUNTS_PATH, markAllRead, SNOOZED_PATH} from '../api/mail.ts';
import {CHECK_INS_PATH} from '../api/search.ts';
import {Count} from './Count.tsx';
import {freshRoute} from '../logic/keptPlace.ts';
import type {PlacePage} from '../logic/keptPlace.ts';
import type {Route} from '../logic/route.ts';
import {routePath} from '../logic/route.ts';
import {inDrafts, scheduledAt} from '../logic/selection.ts';
import {useSendingDrafts} from './compose/composer.ts';
import {Icon, Mark} from '../ui/Icon.tsx';
import {CalendarSidebar} from './calendar/CalendarSidebar.tsx';
import {openContextMenu} from './ContextMenu.tsx';
import {TodayBlock} from './TodayBlock.tsx';
import {UnreadBadge} from './UnreadBadge.tsx';
import {JobsNavItem} from './jobs/index.ts';
import {offered} from './palette/commands.ts';
import {currentRoute, goTo, navigate} from './router.ts';
import {ReleaseRow} from './ReleaseLine.tsx';
import {openSettings} from './settings/store.ts';
import {toggleSidebar, useRail, useSidebarFoldable} from './sidebarRail.ts';
import {toastFailure} from './toast.ts';

/**
 * A page's link, which the app follows itself to the page's kept place (router.ts › goTo). ⌘-click
 * still opens its fresh start in a new tab. `tip` names it, in its tooltip and for a screen reader.
 */
function Link({to, className, style, tip, onContextMenu, children}: {
  to: PlacePage;
  className: string;
  style?: CSSProperties;
  tip?: string;
  onContextMenu?: (event: MouseEvent<HTMLAnchorElement>) => void;
  children: ReactNode;
}) {
  const onClick = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    goTo(to);
  };
  return <a className={className} style={style} aria-label={tip} data-tip={tip} href={routePath(freshRoute(to))} onClick={onClick} onContextMenu={onContextMenu}>{children}</a>;
}

/**
 * Mark all as read from Inbox's right-click: the Inbox page's own, with its Undo,
 * while it shows. Otherwise it works as ⌘K's does.
 */
function markAllReadNow(): () => void {
  const page = offered().commands.find(command => command.id === 'mark-all-read');
  if (page && currentRoute().page === 'inbox') return page.run;
  return () => void markAllRead().catch(toastFailure('Failed to mark all read'));
}

// How long the pointer rests on the rail before the sidebar comes out, so a pass or a quick click on an
// icon doesn't bring it, and how long it's away from it before the sidebar folds back.
const PEEK_OPEN_MS = 200;
const PEEK_CLOSE_MS = 100;
// What the sidebar opens stays part of it: a Today line's card, a menu or popover.
const PEEK_PARTS = '.sb, .sb-edge, .today-card, .pop';

/**
 * The rail brought out by the pointer (from 1100 px). A mouse resting on it for 200 ms shows the
 * whole sidebar over the page. 100 ms anywhere else, or out of the window, folds it back, once no
 * Today card is open from it. On the rail's next-up slot, or with its card open, it stays the rail,
 * so the slot can be clicked.
 */
function usePeek(enabled: boolean) {
  const [peek, setPeek] = useState(false);
  const timer = useRef(0);
  // The rest before it comes out, while one is counting.
  const opening = useRef(0);
  const stopOpening = () => {
    window.clearTimeout(opening.current);
    opening.current = 0;
  };
  if (!enabled && peek) setPeek(false);
  useEffect(() => () => {
    window.clearTimeout(timer.current);
    window.clearTimeout(opening.current);
  }, []);
  useEffect(() => {
    if (!peek) return;
    // A Today line's card open from it holds it out until the card closes.
    const later = () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => (document.querySelector('.today-card') ? later() : setPeek(false)), PEEK_CLOSE_MS);
    };
    const onOver = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(PEEK_PARTS)) window.clearTimeout(timer.current);
      else later();
    };
    const onOut = (event: PointerEvent) => {
      if (!event.relatedTarget) later();
    };
    document.addEventListener('pointerover', onOver);
    document.addEventListener('pointerout', onOut);
    return () => {
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerout', onOut);
    };
  }, [peek]);
  const onPointerOver = (event: ReactPointerEvent) => {
    if (!enabled || peek || event.pointerType !== 'mouse') return;
    if ((event.target instanceof Element && event.target.closest('.next-up')) || document.querySelector('.today-card')) {
      stopOpening();
      return;
    }
    if (opening.current) return;
    opening.current = window.setTimeout(() => {
      opening.current = 0;
      setPeek(true);
    }, PEEK_OPEN_MS);
  };
  return {peek: enabled && peek, onPointerOver, onPointerLeave: stopOpening};
}

/**
 * Alfred, after Jobs: his row (`auto_awesome` in his ink), then Chats and Check-ins as smaller rows
 * under it, as Sent sits under Inbox. Only the current sub-row is lit, never his own row. Check-ins
 * counts the results waiting to be read in the quiet count. On the rail he's his mark alone, lit on
 * his page.
 */
function AlfredNav({route, rail}: {route: Route; rail: boolean}) {
  const {data} = useResource<CheckInsOut>(CHECK_INS_PATH);
  const ready = data?.ready.length ?? 0;
  const here = route.page === 'alfred' ? route.section : null;
  const go = (event: MouseEvent, run: () => void) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    run();
  };
  const alfred = (
    <a className={rail && here ? 'nav alfred on' : 'nav alfred'} href="/alfred" aria-label={rail ? 'Alfred' : undefined} data-tip={rail ? 'Alfred · 5' : undefined} onClick={event => go(event, () => goTo('alfred'))}>
      <Icon name="auto_awesome" alfred />
      <span className="grow">Alfred</span>
      {rail && ready > 0 && <span className="cnt num"><Count value={ready} /></span>}
    </a>
  );
  if (rail) return alfred;
  return (
    <>
      {alfred}
      <a className={here === 'chats' ? 'nav sub on' : 'nav sub'} href="/alfred" onClick={event => go(event, () => navigate({page: 'alfred', section: 'chats', open: null}))}>
        <Icon name="forum" size={16} />
        <span className="grow">Chats</span>
      </a>
      <a className={here === 'check-ins' ? 'nav sub on' : 'nav sub'} href="/alfred/check-ins" onClick={event => go(event, () => navigate({page: 'alfred', section: 'check-ins', open: null}))}>
        <Icon name="schedule" size={16} />
        <span className="grow">Check-ins</span>
        {ready > 0 && <span className="cnt num" data-tip="Ready to read"><Count value={ready} /></span>}
      </a>
    </>
  );
}

/** The sidebar. */
export function Sidebar({route}: {route: Route}) {
  const {data: counts} = useResource<MailCountsOut>(COUNTS_PATH);
  const {data: drafts} = useResource<DraftsOut>(DRAFTS_PATH);
  const {data: snoozed} = useResource<SnoozedOut>(SNOOZED_PATH);
  // The server lists emails being sent and scheduled ones with the drafts: each count takes its own.
  const sent = useSendingDrafts();
  const scheduled = drafts?.drafts.filter(row => scheduledAt(row)).length ?? 0;
  const writing = drafts?.drafts.filter(row => inDrafts(row) && !sent.has(row.id)).length ?? 0;
  const folded = useRail();
  const foldable = useSidebarFoldable();
  const {peek, onPointerOver, onPointerLeave} = usePeek(folded && foldable);
  const rail = folded && !peek;
  // The rail names each icon in its tooltip and for a screen reader. The full sidebar shows the names.
  const named = (label: string) => (rail ? label : undefined);

  return (
    <>
      <aside data-theme="night" className={['sb', rail && 'rail', peek && 'peek'].filter(Boolean).join(' ')} onPointerOver={onPointerOver} onPointerLeave={onPointerLeave}>
        <div className="sb-top">
          <Mark />
          {!rail && <span className="sb-name">Setpoint</span>}
        </div>
        <Link className={route.page === 'inbox' || (rail && (route.page === 'sent' || route.page === 'drafts' || route.page === 'snoozed' || route.page === 'scheduled')) ? 'nav on' : 'nav'} tip={named('Inbox')} to="inbox"
          onContextMenu={event => counts && counts.unread > 0 && openContextMenu(event, event.currentTarget, [
            {id: 'mark-all-read', label: 'Mark all as read', icon: 'mark_email_read', hint: '⇧I', run: markAllReadNow()},
          ])}>
          <Icon name="inbox" />
          <span className="grow">Inbox</span>
          {counts && <UnreadBadge value={counts.unread} tip="Unread" />}
        </Link>
        {!rail && (
          <Link className={route.page === 'sent' ? 'nav sub on' : 'nav sub'} to="sent">
            <Icon name="send" size={16} />
            <span className="grow">Sent</span>
          </Link>
        )}
        {!rail && writing > 0 && (
          <Link className={route.page === 'drafts' ? 'nav sub on' : 'nav sub'} to="drafts">
            <Icon name="draft" size={16} />
            <span className="grow">Drafts</span>
            <span className="cnt num"><Count value={writing} /></span>
          </Link>
        )}
        {!rail && snoozed !== undefined && snoozed.rows.length > 0 && (
          <Link className={route.page === 'snoozed' ? 'nav sub on' : 'nav sub'} to="snoozed">
            <Icon name="snooze" size={16} />
            <span className="grow">Snoozed</span>
            <span className="cnt num"><Count value={snoozed.rows.length} /></span>
          </Link>
        )}
        {!rail && scheduled > 0 && (
          <Link className={route.page === 'scheduled' ? 'nav sub on' : 'nav sub'} to="scheduled">
            <Icon name="schedule_send" size={16} />
            <span className="grow">Scheduled</span>
            <span className="cnt num"><Count value={scheduled} /></span>
          </Link>
        )}
        <Link className={route.page === 'calendar' ? 'nav on' : 'nav'} tip={named('Calendar')} to="calendar">
          <Icon name="calendar_month" />
          <span className="grow">Calendar</span>
        </Link>
        <Link className={route.page === 'news' ? 'nav on' : 'nav'} tip={named('News')} to="news">
          <Icon name="newspaper" />
          <span className="grow">News</span>
        </Link>
        <JobsNavItem current={route.page === 'jobs'} />
        <AlfredNav route={route} rail={rail} />
        {rail ? <TodayBlock rail /> : <>{route.page === 'calendar' && <CalendarSidebar route={route} />}<TodayBlock /></>}
        <div className="sb-foot">
          <ReleaseRow rail={rail} />
          {/* Settings opens over the page (settings/store.ts). Its address still works in a new tab. */}
          <a className="nav" aria-label={named('Settings')} data-tip={named('Settings · ⌘,')} href={routePath({page: 'settings', section: 'accounts'})} onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
            event.preventDefault();
            openSettings('accounts');
          }}>
            <Icon name="settings" />
            <span className="grow">Settings</span>
            <span className="kbd">⌘,</span>
          </a>
        </div>
      </aside>
      {foldable && <SidebarEdge rail={folded} peek={peek} />}
    </>
  );
}

/**
 * The sidebar's right edge, from 1100 px up. A click opens the rail or folds the sidebar, as `` ` ``
 * does. On the sidebar the pointer brought out, it keeps it open.
 * At rest it's only the border. Under the pointer, as the reading pane's edge (styles.css), a 2 px
 * `accent` line covers it and a pill at its middle shows which way it goes. It sits beside the sidebar,
 * not in it, since the sidebar clips.
 */
function SidebarEdge({rail, peek}: {rail: boolean; peek: boolean}) {
  const label = peek ? 'Keep the sidebar open' : rail ? 'Open the sidebar' : 'Fold the sidebar';
  return (
    <button className="sb-edge" type="button" aria-label={label} aria-expanded={!rail} data-tip={`${label} · \``}
      onClick={() => toggleSidebar()}>
      <span className="grip"><Icon name={rail ? 'chevron_right' : 'chevron_left'} size={14} /></span>
    </button>
  );
}
