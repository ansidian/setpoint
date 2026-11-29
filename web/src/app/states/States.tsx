// Health and states on the page (board 19a): the needs-reconnect bar
// and the stale and failing lines at the top of the Inbox, and the offline pill over the page, with
// everything under it dimmed and changes disabled (App.tsx dims; client.ts refuses changes). The
// same pill says when Setpoint can't be reached at launch, under the mark (Root.tsx).
import type {AccountOut, TriageStatusOut} from '@setpoint/shared';
import {useCallback, useEffect, useRef, useState} from 'react';
import {checkSession, timeZone} from '../../api/auth.ts';
import {useResource} from '../../api/client.ts';
import {retryNow, useOfflineSince, writesRefused} from '../../api/live.ts';
import {ACCOUNTS_PATH, TRIAGE_PATH} from '../../api/mail.ts';
import {authorizeGmail} from '../../api/settings.ts';
import {offlineRefuses} from '../../logic/live.ts';
import {offlineSinceText} from '../../logic/offline.ts';
import {inboxHealthLines, reconnectLine, reconnectTarget, triageNote} from '../../logic/health.ts';
import type {SourceLine} from '../../logic/health.ts';
import {DONE_MS, lineMovesOn, nextLines} from '../../logic/stateLines.ts';
import type {LinePhase, ShownLine} from '../../logic/stateLines.ts';
import {motion} from '../../tokens.ts';
import {Icon, Mark} from '../../ui/Icon.tsx';
import {isTyping} from '../../ui/keys.ts';
import {useAccounts} from '../accounts.ts';
import {useNow} from '../clock.ts';
import {foldRef, leaveCopy} from '../fold.ts';
import {openSettings} from '../settings/store.ts';
import {toastFailure} from '../toast.ts';
import {useCheckNow} from './checkNow.ts';
import './states.css';

/** The Inbox's bars: the needs-reconnect bar, or a stale or failing account's line. */
type Bar = {kind: 'reconnect'; text: string} | ({kind: 'line'} & SourceLine);

/**
 * "Business needs sign-in · Reconnect", then "Personal, as of 9:14 PM · Check now" for each stale or
 * failing account, folding in as they come and out as they go. Null while there are none.
 */
export function useHealthBars() {
  const {list} = useAccounts();
  const now = useNow();
  const reconnect = reconnectLine(list);
  const bars: {key: string; line: Bar}[] = [
    ...(reconnect ? [{key: 'reconnect', line: {kind: 'reconnect' as const, text: reconnect}}] : []),
    ...inboxHealthLines(list, now, timeZone()).map(line => ({key: `line:${line.key}`, line: {kind: 'line' as const, ...line}})),
  ];
  const {shown, moveOn} = useShownLines(bars);
  if (!shown.length) return null;
  return (
    <>
      {shown.map(({key, line, phase}) => (line.kind === 'reconnect'
        ? <ReconnectBar key={key} text={line.text} accounts={list} phase={phase} onMoveOn={from => moveOn(key, from)} />
        : <HealthBar key={key} line={line} phase={phase} onMoveOn={from => moveOn(key, from)} />))}
    </>
  );
}

/**
 * The lines as they show while they change (logic/stateLines.ts): one that arrives folds
 * in, and one that goes folds out, after 1.2 s of its last words if `holds` says it has any. The first
 * paint shows them as they are.
 */
export function useShownLines<T>(next: {key: string; line: T}[], holds: (line: T) => boolean = () => false) {
  const signature = JSON.stringify(next);
  const [state, setState] = useState(() => ({signature, shown: next.map((entry): ShownLine<T> => ({...entry, phase: 'here'}))}));
  let {shown} = state;
  if (state.signature !== signature) {
    shown = nextLines(state.shown, next, holds);
    setState({signature, shown});
  }
  const moveOn = useCallback((key: string, from: 'done' | 'out') => setState(last => ({...last, shown: lineMovesOn(last.shown, key, from)})), []);
  return {shown, moveOn};
}

/**
 * A line's motion by its phase: the ref that folds it in or out (app/fold.ts, as rows fold), and its
 * time. Done, it folds out after 1.2 s. Folded out, it goes.
 */
export function useLinePhase(phase: LinePhase, onMoveOn: (from: 'done' | 'out') => void) {
  const moveOn = useRef(onMoveOn);
  useEffect(() => {
    moveOn.current = onMoveOn;
  });
  useEffect(() => {
    if (phase !== 'done' && phase !== 'out') return;
    const timer = window.setTimeout(() => moveOn.current(phase), phase === 'done' ? DONE_MS : motion.medium);
    return () => window.clearTimeout(timer);
  }, [phase]);
  return foldRef(phase === 'in' ? 'in' : phase === 'out' ? 'out' : null);
}

function ReconnectBar({text, accounts, phase, onMoveOn}: {text: string; accounts: AccountOut[]; phase: LinePhase; onMoveOn: (from: 'done' | 'out') => void}) {
  const ref = useLinePhase(phase, onMoveOn);
  return (
    <div ref={ref} className="hbar caution" role="alert">
      <Icon name="sync_problem" size={16} />
      <span>{text}</span>
      <button className="act" type="button" onClick={() => reconnectFrom(accounts)}>Reconnect</button>
    </div>
  );
}

/** The bar's Reconnect: Google's sign-in for the one Gmail account needing it, else Settings › Accounts. */
export function reconnectFrom(accounts: AccountOut[]) {
  const target = reconnectTarget(accounts);
  if (target === 'settings') {
    openSettings('accounts');
    return;
  }
  const label = accounts.find(account => account.id === target.gmail)?.label ?? 'the account';
  authorizeGmail(target.gmail).then(({url}) => window.location.assign(url), toastFailure(`Failed to reconnect ${label}`));
}

/** A stale or failing account's line, with its fix on it: Check now, "Checking…" until the check lands. */
function HealthBar({line, phase, onMoveOn}: {line: SourceLine; phase: LinePhase; onMoveOn: (from: 'done' | 'out') => void}) {
  const ref = useLinePhase(phase, onMoveOn);
  const check = useCheckNow(line.source === null ? undefined : {id: line.source, health: line.health}, ACCOUNTS_PATH);
  return (
    <div ref={ref} className={`hbar ${line.state === 'failing' ? 'failing' : 'muted'}`}>
      <Icon name={line.state === 'failing' ? 'warning' : 'history'} size={16} />
      <span className="num ell" data-tip={line.tip}>{line.text}</span>
      {line.source !== null && <CheckNow check={check} />}
    </div>
  );
}

/** Check now after a line's words, a pill the gap sets apart: the button, "Checking…" while it runs, or why it couldn't start. */
export function CheckNow({check}: {check: ReturnType<typeof useCheckNow>}) {
  return check.text === null
    ? <button className="check-now" type="button" onClick={check.run}>Check now</button>
    : <span className={check.failed ? 'check-now failed' : 'check-now checking'} role="status">{check.text}</span>;
}

/** The Unsorted group's "Triage is down, as of 9:09 AM", while it is. */
export function TriageNote() {
  const {data} = useResource<TriageStatusOut>(TRIAGE_PATH);
  const note = triageNote(data, useNow(), timeZone());
  return note && <span className="gh-note num"><Icon name="warning" size={16} />{note}</span>;
}

/** The offline pill: `cloud_off`, what's wrong and that it's retrying, and Retry now. */
function Pill({text, onRetry, leaves = false}: {text: string; onRetry: () => void; leaves?: boolean}) {
  return (
    <div ref={leaves ? fadeWhenGone : undefined} className="offline-pill" role="status">
      <Icon name="cloud_off" size={16} />
      <span className="num">{text}</span>
      <button className="retry" type="button" onClick={onRetry}><Icon name="refresh" size={16} />Retry now</button>
    </div>
  );
}

/**
 * "Offline, as of 9:41 PM, retrying" and Retry now, once Setpoint's live stream has been down 2 s
 * (live.ts).
 */
export function OfflinePill() {
  const since = useOfflineSince();
  // Changes are refused from the moment the stream drops (asked as each key comes, so one pressed with
  // the drop is caught too), but for the few kept until Setpoint is back (api/queue.ts). The keys that
  // change something else reach nothing, while reading goes on (J, K, Enter, the arrows). A field's typing, Settings and ⌘K keep their keys
  // (their changes are refused, client.ts).
  useEffect(() => {
    const block = (event: KeyboardEvent) => {
      if (!writesRefused() || !offlineRefuses(event) || isTyping(event) || (event.target instanceof Element && event.target.closest('.offline-pill, .settings, .palette'))) return;
      event.stopPropagation();
    };
    window.addEventListener('keydown', block, true);
    return () => window.removeEventListener('keydown', block, true);
  }, []);
  const now = useNow();
  if (since === null) return null;
  // On another day (a launch from what was kept yesterday), the date too: "Offline, as of Nov 27, 6:02 PM".
  return <Pill text={`Offline, as of ${offlineSinceText(since, now, timeZone())}, retrying`} onRetry={retryNow} leaves />;
}

/**
 * Back online, the pill fades out over 120 ms where it was rather than vanishing. It came
 * in from 8 px above over 180 ms (states.css).
 */
const fadeWhenGone = (pill: HTMLDivElement | null) => {
  if (!pill) return;
  return () => leaveCopy(pill, () => [{opacity: 1}, {opacity: 0}], {duration: motion.fast, easing: motion.ease});
};

/**
 * Setpoint unreachable at launch (a deploy, a restart): the mark, dimmed, where the sign-in card's
 * top sits, and the offline pill under it, not the sign-in card. Root asks again every few seconds.
 * Retry now asks at once.
 */
export function Unreachable() {
  return (
    <div className="boot unreachable">
      <div className="boot-at">
        <Mark size={36} />
        <Pill text="Can’t reach Setpoint, retrying" onRetry={() => void checkSession()} />
      </div>
    </div>
  );
}
