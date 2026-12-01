// A check-in's result waiting to be read, said on every page. On the desktop it's a band in the
// frame between the page's header and its cards (App.tsx), a plain card with Alfred's mark: "Check-in",
// the user's own words and when they said them, then his finding, its first sentence at 500, with
// Open conversation (the run's chat, which reads it) and Done. On the phone it's the card Alfred's
// pill grows into above the tab bar (PhoneAlfred.tsx), the same words and the two actions side by
// side. Both are neutral: the follow-up the user asked for is waiting to be read, nothing more.
//
// Several waiting show one at a time, the oldest first, counted ("1 of 3"); Done or Open conversation
// brings the next. The last one chosen folds away, the cards sliding back up. It stays until one is
// chosen, on every device (the `alfred` live event refreshes Check-ins). On Alfred's page, the one
// whose run chat is open isn't shown: opening it reads it. A run that couldn't go says why, with
// Done alone. The launch loads Check-ins before the app draws, so one waiting then is there from the
// first paint; one that comes later folds in.
import type {CheckInOut, CheckInsOut} from '@setpoint/shared';
import {useLayoutEffect, useRef} from 'react';
import type {MouseEvent} from 'react';
import {timeZone as zoneOf} from '../../api/auth.ts';
import {useResource} from '../../api/client.ts';
import {CHECK_INS_PATH} from '../../api/search.ts';
import {bandCheckIn, findingParts, pastWhen} from '../../logic/alfredPage.ts';
import {fullTimestamp} from '../../logic/format.ts';
import type {Route} from '../../logic/route.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useNow} from '../clock.ts';
import {foldAway, foldIn} from '../fold.ts';
import {navigate} from '../router.ts';
import {chatRoute, markDone} from './chats.ts';

/** The result to show now, and how many wait, or null. */
export function useWaitingResult(route: Route) {
  const {data} = useResource<CheckInsOut>(CHECK_INS_PATH);
  const openChat = route.page === 'alfred' && route.section === 'chats' ? route.open : null;
  return data ? bandCheckIn(data.ready, openChat) : null;
}

/** Open conversation and Done, each first folding the band or card it's on away when it's the last. */
function actions(checkIn: CheckInOut, last: boolean) {
  const leave = (event: MouseEvent<HTMLElement>) => {
    if (last) foldAway(event.currentTarget.closest('.ci-band, .ci-card'));
  };
  return {
    open: checkIn.run ? (event: MouseEvent<HTMLElement>) => {
      leave(event);
      navigate(chatRoute(checkIn.run!.conversation_id, checkIn.run!.archived));
    } : null,
    done: (event: MouseEvent<HTMLElement>) => {
      leave(event);
      markDone(checkIn);
    },
  };
}

/** The desktop's band, in the frame between the header and the cards. */
export function CheckInBand({route}: {route: Route}) {
  const waiting = useWaitingResult(route);
  const now = useNow();
  const zone = zoneOf();
  const band = useRef<HTMLElement>(null);
  const shown = waiting !== null;
  // There from the first paint (the launch loads Check-ins first: api/auth.ts) it just is; known
  // after the page drew, it folds in rather than appearing.
  const was = useRef(shown);
  useLayoutEffect(() => {
    if (shown && !was.current) foldIn(band.current);
    was.current = shown;
  }, [shown]);
  if (!waiting) return null;
  const {checkIn, count} = waiting;
  const {lead, rest} = findingParts(checkIn);
  const act = actions(checkIn, count === 1);
  return (
    <section ref={band} className={checkIn.error ? 'ci-band failed' : 'ci-band'} aria-label="Check-in ready to read" data-id={checkIn.check_in_id}>
      <Icon name="auto_awesome" size={18} alfred />
      <div className="ci-lines">
        <span className="ci-l1">
          <span className="ci-h">Check-in</span>
          {count > 1 && <span className="ci-n num"> · 1 of {count}</span>}
          <span className="ci-words"> · “{checkIn.asked}”</span>
          <span className="ci-when num" data-tip={fullTimestamp(checkIn.asked_at, zone)}> · {pastWhen(checkIn.asked_at, now, zone)}</span>
        </span>
        <span className="ci-l2"><b>{lead}</b>{rest && <> <span className="ci-rest">{rest}</span></>}</span>
      </div>
      {act.open && <button className="btn" type="button" onClick={act.open}>Open conversation</button>}
      <button className="btn out" type="button" onClick={act.done}><Icon name="check" size={17} />Done</button>
    </section>
  );
}

/** The phone's card, where Alfred's pill was, above the tab bar. */
export function PhoneCheckInCard({waiting}: {waiting: {checkIn: CheckInOut; count: number}}) {
  const now = useNow();
  const zone = zoneOf();
  const card = useRef<HTMLElement>(null);
  // The lists keep room for it at their foot (alfred.css), as tall as it is.
  useLayoutEffect(() => {
    const element = card.current;
    const main = element?.closest<HTMLElement>('.main');
    if (!element || !main) return;
    const observer = new ResizeObserver(() => main.style.setProperty('--ci-card', `${element.offsetHeight}px`));
    observer.observe(element);
    return () => {
      observer.disconnect();
      main.style.removeProperty('--ci-card');
    };
  }, []);
  const {checkIn, count} = waiting;
  const {lead, rest} = findingParts(checkIn);
  const act = actions(checkIn, count === 1);
  return (
    <section ref={card} className={checkIn.error ? 'ci-card failed' : 'ci-card'} aria-label="Check-in ready to read" data-id={checkIn.check_in_id}>
      <div className="ci-head">
        <Icon name="auto_awesome" size={16} alfred />
        <span className="ci-h">Check-in</span>
        {count > 1 && <span className="ci-n num">1 of {count}</span>}
      </div>
      <p className="ci-words">“{checkIn.asked}” <span className="ci-when num">· {pastWhen(checkIn.asked_at, now, zone)}</span></p>
      <p className="ans ci-finding"><b>{lead}</b>{rest && ` ${rest}`}</p>
      <div className="ci-acts">
        {act.open && <button className="btn" type="button" onClick={act.open}>Open conversation</button>}
        <button className="btn out" type="button" onClick={act.done}><Icon name="check" size={17} />Done</button>
      </div>
    </section>
  );
}
