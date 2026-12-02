// Alfred's pane with no chat open, in the Inbox's, News's and Jobs's shape (EmptyPane): one block
// centred across the pane, a third of the way down. It holds Alfred's mark in his ink, then the
// field that starts a new chat, then what his check-ins hold: those Ready to read, and the next to
// run, as a neutral band over a boxed row each (a result opens its chat, an upcoming one its
// editor). With none, a quiet line says so. The foot says how long chats are kept (Settings ›
// Alfred), led by a trouble chip when there's no key, and the keys sit under the card. The first
// question turns the pane into the chat as it's answered (AlfredPage.tsx).
import type {AiOut, CheckInOut, CheckInsOut, Settings} from '@setpoint/shared';
import {useEffect, useRef, useState} from 'react';
import {timeZone as zoneOf} from '../../api/auth.ts';
import {useResource} from '../../api/client.ts';
import {SETTINGS_PATH} from '../../api/items.ts';
import {CHECK_INS_PATH} from '../../api/search.ts';
import {AI_PATH} from '../../api/settings.ts';
import {keptLine, pastWhen} from '../../logic/alfredPage.ts';
import {snoozeWhen} from '../../logic/snooze.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useNow} from '../clock.ts';
import {EmptyPane} from '../EmptyPane.tsx';
import type {PaneKey, PaneTrouble} from '../EmptyPane.tsx';
import {navigate} from '../router.ts';
import {openSettings} from '../settings/store.ts';
import {chatRoute} from './chats.ts';

const KEYS: PaneKey[] = [
  {keys: ['↵'], does: 'Ask'},
  {keys: ['/'], does: 'Search chats'},
];

// The rows the block shows of each group, so it stays one block.
const SHOWN = 3;


/** `onClose`: Esc in an empty field, which in the compact tier puts the pane away from over the list. */
export function AlfredDay({onAsk, onClose}: {onAsk: (question: string) => void; onClose?: () => void}) {
  const {data: settings} = useResource<Settings>(SETTINGS_PATH);
  const {data: ai} = useResource<AiOut>(AI_PATH);
  const trouble: PaneTrouble[] = ai && !ai.keys.anthropic
    ? [{text: 'Alfred needs an Anthropic key', glyph: 'error', fix: {label: 'Settings › AI', run: () => openSettings('ai')}}]
    : [];
  return (
    <EmptyPane label="New chat" keys={KEYS} trouble={trouble} foot={settings && <p className="md-kept">{keptLine(settings.alfred.archive_after_days)}</p>}>
      <AlfredDayBlock onAsk={onAsk} onClose={onClose} />
    </EmptyPane>
  );
}

/**
 * The block itself: the mark, the field and the check-ins. The phone's New chat sheet holds it alone,
 * its field taking the keys at once so the keyboard rises, and says there when there's no key. An
 * empty tab in Alfred's window holds it compact (`windowed`), its field taking the keys when `focus`
 * says, as New chat's + does.
 */
export function AlfredDayBlock({onAsk, onClose, phone = false, windowed = false, focus = false}: {onAsk: (question: string) => void; onClose?: () => void; phone?: boolean; windowed?: boolean; focus?: boolean}) {
  const {data: checkIns} = useResource<CheckInsOut>(CHECK_INS_PATH);
  const {data: ai} = useResource<AiOut>(AI_PATH);
  const now = useNow();
  const zone = zoneOf();
  const [draft, setDraft] = useState('');
  const field = useRef<HTMLInputElement>(null);
  // On the phone the field takes the keys as the sheet comes (it's opened by a tap). On the desktop
  // arriving on the page leaves the caret alone; New chat, pressed, gives the field the keys (AlfredPage.tsx).
  useEffect(() => {
    if (phone) field.current?.focus({preventScroll: true});
  }, [phone]);
  const ready = checkIns?.ready.slice(0, SHOWN) ?? [];
  // One on hold (asked "only if it's not done", its tasks done) isn't coming up.
  const upcoming = checkIns?.upcoming.filter(one => !one.held).slice(0, SHOWN) ?? [];
  const ask = () => {
    if (!draft.trim()) return;
    onAsk(draft);
    setDraft('');
  };
  return (
      <div className={['mail-day alf-day', phone && 'phone', windowed && 'win'].filter(Boolean).join(' ')}>
        <span className="alf-day-mark"><Icon name="auto_awesome" size={windowed ? 26 : 36} alfred /></span>
        <label className="alf-ask">
          <input ref={field} className="grow" aria-label="Ask Alfred" autoFocus={focus} placeholder="Ask about your mail or calendar…" value={draft}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                ask();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                if (draft) setDraft('');
                else {
                  event.currentTarget.blur();
                  onClose?.();
                }
              }
            }} />
          <button className="alf-ask-go" type="button" aria-label="Ask" data-tip="Ask · ↵" disabled={!draft.trim()} onMouseDown={event => event.preventDefault()} onClick={ask}>
            <Icon name="arrow_upward" size={16} />
          </button>
        </label>
        {checkIns && (ready.length > 0 || upcoming.length > 0) && (
          <div className="alf-day-groups">
            {ready.length > 0 && (
              <section className="nd-recap" aria-label="Ready to read">
                <p className="md-need nd-away"><Icon name="schedule" size={18} /><span>Ready to read</span><span className="num alf-day-n">{checkIns.ready.length}</span></p>
                <ol className="nd-list">{ready.map(one => <li key={one.check_in_id}><DayRow checkIn={one} now={now} timeZone={zone} /></li>)}</ol>
              </section>
            )}
            {upcoming.length > 0 && (
              <section className="nd-recap" aria-label="Coming up">
                <p className="md-need nd-away"><Icon name="schedule" size={18} /><span>Coming up</span></p>
                <ol className="nd-list">{upcoming.map(one => <li key={one.check_in_id}><DayRow checkIn={one} now={now} timeZone={zone} /></li>)}</ol>
              </section>
            )}
          </div>
        )}
        {checkIns && !ready.length && !upcoming.length && (
          <p className="jd-none"><Icon name="schedule" size={14} /><span>No check-ins waiting</span></p>
        )}
        {phone && ai && !ai.keys.anthropic && <p className="jd-none alf-day-trouble"><Icon name="error" size={14} /><span>Alfred needs an Anthropic key in Settings › AI on the desktop</span></p>}
      </div>
  );
}

/** A check-in in the block: what Alfred checks or found, its chat, and when. A result opens its chat; an upcoming one, its editor. */
function DayRow({checkIn, now, timeZone}: {checkIn: CheckInOut; now: number; timeZone: string}) {
  const ready = checkIn.status === 'ready';
  const open = () => (ready && checkIn.run
    ? navigate(chatRoute(checkIn.run.conversation_id, checkIn.run.archived))
    : navigate({page: 'alfred', section: 'check-ins', open: ready ? null : checkIn.check_in_id}));
  const chat = (ready ? checkIn.run?.name ?? checkIn.chat?.name : checkIn.chat?.name ?? checkIn.run?.name) ?? null;
  return (
    <button type="button" className={ready ? 'alf-day-row unread' : 'alf-day-row'} data-id={checkIn.check_in_id} onClick={open}>
      {ready && <i className="dot" />}
      <span className="what">{ready ? checkIn.error ? `Couldn’t check: ${checkIn.error}` : checkIn.finding ?? checkIn.what : checkIn.what}</span>
      <span className="when num">{ready && checkIn.ran_at ? pastWhen(checkIn.ran_at, now, timeZone) : snoozeWhen(checkIn.due_at, now, timeZone)}</span>
      {chat && <span className="chat">{chat}</span>}
    </button>
  );
}
