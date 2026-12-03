// A check-in's result waiting to be read, said on every page. On the desktop it's a band in the
// frame between the page's header and its cards (App.tsx), a plain card with Alfred's mark: "Check-in",
// the user's own words and when they said them, then his finding, its first sentence at 500, with
// Open conversation (the run's chat, which reads it), Mark done when it rests on one task that is still
// open (completing it in Todoist and closing the check-in, Undo in its toast putting both back; then
// it's the one filled button, Open conversation an outline like the rest), Ask
// again (AskAgain.tsx: the same check-in back in Upcoming, to run again in its chat at the time
// picked) and Done. On the phone it's the card Alfred's pill grows into above the tab bar
// (PhoneAlfred.tsx), the same words and actions, Open conversation on a row of its own and the rest
// sharing the next, Ask again's times in a bottom sheet. Both take Alfred's one hue as the follow-up the user asked for waits: two lights in his
// mark's gradient on the border's top-right and bottom-left corners (CornerGlow). They travel there
// the first time this device shows that check-in's run (each run asked again too) and rest lit
// after, through page changes. One that couldn't run stays plain, with Done alone.
//
// Several waiting show one at a time, the oldest first, counted ("1 of 3"); Done, Mark done, Ask again
// or Open conversation brings the next. The last one chosen folds away, the cards sliding back up. It stays until one is
// chosen, on every device (the `alfred` live event refreshes Check-ins). On Alfred's page, the one
// whose run chat is open isn't shown: opening it reads it. A run that couldn't go says why, with
// Done alone. The launch loads Check-ins before the app draws, so one waiting then is there from the
// first paint; one that comes later folds in. A reminder says "Reminder" and its own words, with Ask
// again and Done: it has no chat to open.
import type {CheckInOut, CheckInsOut} from '@setpoint/shared';
import {useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import type {CSSProperties, MouseEvent} from 'react';
import {timeZone as zoneOf} from '../../api/auth.ts';
import {useResource} from '../../api/client.ts';
import {CHECK_INS_PATH} from '../../api/search.ts';
import {askedWords, bandCheckIn, findingParts, isReminder, pastWhen} from '../../logic/alfredPage.ts';
import {cornerGlow, GLOW_MS, glowFor} from '../../logic/checkInGlow.ts';
import {fullTimestamp} from '../../logic/format.ts';
import type {Route} from '../../logic/route.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useNow} from '../clock.ts';
import {foldAway, foldIn} from '../fold.ts';
import {navigate} from '../router.ts';
import {AskAgain} from './AskAgain.tsx';
import {askAgainCheckIn, chatRoute, markDone, markTaskDone} from './chats.ts';

/** The result to show now, and how many wait, or null. */
export function useWaitingResult(route: Route) {
  const {data} = useResource<CheckInsOut>(CHECK_INS_PATH);
  const openChat = route.page === 'alfred' && route.section === 'chats' ? route.open : null;
  return data ? bandCheckIn(data.ready, openChat) : null;
}

/**
 * Open conversation, Ask again and Done, each first folding the band or card it's on away when it's
 * the last (Ask again's, found by the check-in, as its pick comes from a menu or sheet).
 */
function actions(checkIn: CheckInOut, last: boolean) {
  const leave = (event?: MouseEvent<HTMLElement>) => {
    if (last) foldAway(event?.currentTarget.closest('.ci-band, .ci-card') ?? document.querySelector(`:is(.ci-band, .ci-card)[data-id="${checkIn.check_in_id}"]`));
  };
  return {
    open: checkIn.run && !checkIn.error ? (event: MouseEvent<HTMLElement>) => {
      leave(event);
      navigate(chatRoute(checkIn.run!.conversation_id, checkIn.run!.archived));
    } : null,
    done: (event: MouseEvent<HTMLElement>) => {
      leave(event);
      markDone(checkIn);
    },
    task: checkIn.mark_done ? (event: MouseEvent<HTMLElement>) => {
      leave(event);
      markTaskDone(checkIn);
    } : null,
    again: (at: string) => {
      leave();
      return askAgainCheckIn(checkIn, at);
    },
  };
}

/** Mark done, naming the task it completes in its tip. */
function MarkDone({task, onClick}: {task: string; onClick: (event: MouseEvent<HTMLElement>) => void}) {
  return <button className="btn" type="button" data-tip={`Complete ${task}`} onClick={onClick}><Icon name="task_alt" size={17} />Mark done</button>;
}

// When each check-in run's glow first played on this device, by check-in and run.
const started = new Map<string, number>();

/**
 * The lights on a band's or card's border, drawn for its real size: a bloom behind it, in Light a
 * tint from its edge inward, and a hairline on its edge (alfred.css). Keyed by the check-in, so the
 * next one coming up plays afresh.
 */
function CornerGlow({checkIn, tail, head}: {checkIn: CheckInOut; tail: number; head: number}) {
  const box = useRef<HTMLDivElement>(null);
  const ink = `ci-glow-${useId().replace(/[^\w-]/g, '')}`;
  const run = `${checkIn.check_in_id}:${checkIn.ran_at}`;
  const [how] = useState(() => glowFor(checkIn.error !== null, started.get(run) ?? null, performance.now()));
  const [size, setSize] = useState<{width: number; height: number; radius: number} | null>(null);
  useEffect(() => {
    if (!started.has(run)) started.set(run, performance.now());
  }, [run]);
  // Its layout size, not its drawn box: the phone's card rises and the band folds in as transforms.
  useLayoutEffect(() => {
    const card = box.current?.parentElement;
    if (!card) return;
    const measure = () => {
      const next = {width: card.offsetWidth, height: card.offsetHeight, radius: parseFloat(getComputedStyle(card).borderTopLeftRadius) || 0};
      setSize(last => (last && last.width === next.width && last.height === next.height && last.radius === next.radius ? last : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => observer.disconnect();
  }, []);
  if (!how) return null;
  const glow = size && cornerGlow(size.width, size.height, size.radius, tail, head);
  const rects = glow?.layers.map((layer, index) => (
    <rect key={index} x={0.5} y={0.5} width={glow.width} height={glow.height} rx={glow.radius} strokeDasharray={layer.dash} strokeOpacity={glow.alpha}
      style={{'--o': layer.offset} as CSSProperties} />
  ));
  const svg = {width: size?.width ?? 0, height: size?.height ?? 0, fill: 'none', stroke: `url(#${ink})`};
  return (
    <div ref={box} className={how.play ? 'ci-glow play' : 'ci-glow'} aria-hidden="true"
      style={{'--ci-travel': glow?.travel ?? 0, '--ci-ms': `${GLOW_MS}ms`, '--ci-into': `${how.play ? -how.into : 0}ms`} as CSSProperties}>
      <svg className="ci-glow-bloom" {...svg}>{rects}</svg>
      <div className="ci-glow-tint"><svg {...svg}>{rects}</svg></div>
      <svg className="ci-glow-line" {...svg}>
        <defs>
          <linearGradient id={ink} x1="0" y1="1" x2="1" y2="0">
            <stop offset="0" style={{stopColor: 'var(--cool)'}} />
            <stop offset="1" style={{stopColor: 'var(--violet)'}} />
          </linearGradient>
        </defs>
        {rects}
      </svg>
    </div>
  );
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
          <span className="ci-h">{isReminder(checkIn) ? 'Reminder' : 'Check-in'}</span>
          {count > 1 && <span className="ci-n num"> · 1 of {count}</span>}
          <span className="ci-words"> · {askedWords(checkIn)}</span>
          <span className="ci-when num" data-tip={fullTimestamp(checkIn.asked_at, zone)}> · {pastWhen(checkIn.asked_at, now, zone)}</span>
        </span>
        <span className="ci-l2"><b>{lead}</b>{rest && <> <span className="ci-rest">{rest}</span></>}</span>
      </div>
      {act.open && <button className={act.task ? 'btn out' : 'btn'} type="button" onClick={act.open}>Open conversation</button>}
      {act.task && <MarkDone task={checkIn.mark_done!.title} onClick={act.task} />}
      {!checkIn.error && <AskAgain key={checkIn.check_in_id} dueAt={checkIn.due_at} onPick={act.again} />}
      <button className="btn out" type="button" onClick={act.done}><Icon name="check" size={17} />Done</button>
      <CornerGlow key={`${checkIn.check_in_id}:${checkIn.ran_at}`} checkIn={checkIn} tail={280} head={70} />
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
        <span className="ci-h">{isReminder(checkIn) ? 'Reminder' : 'Check-in'}</span>
        {count > 1 && <span className="ci-n num">1 of {count}</span>}
      </div>
      <p className="ci-words">{askedWords(checkIn)} <span className="ci-when num">· {pastWhen(checkIn.asked_at, now, zone)}</span></p>
      <p className="ans ci-finding"><b>{lead}</b>{rest && ` ${rest}`}</p>
      <div className="ci-acts">
        {act.open && <button className={act.task ? 'btn out' : 'btn'} type="button" onClick={act.open}>Open conversation</button>}
        {act.task && <MarkDone task={checkIn.mark_done!.title} onClick={act.task} />}
        {!checkIn.error && <AskAgain key={checkIn.check_in_id} dueAt={checkIn.due_at} phone onPick={act.again} />}
        <button className="btn out" type="button" onClick={act.done}><Icon name="check" size={17} />Done</button>
      </div>
      <CornerGlow key={`${checkIn.check_in_id}:${checkIn.ran_at}`} checkIn={checkIn} tail={180} head={70} />
    </section>
  );
}
