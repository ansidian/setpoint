// What the floating detail shows of an item (board 12a): the colour dot and title, the date and
// time, the place and its address (a link alone as `videocam` and its host, and any link with Open),
// the event's own link when its place has none (`link` and its host, with Open), Time to Leave (in
// `caution` once it's time to go and gone once the event starts, as in the day agenda), attendees, a
// recurring event's repeat, reminders and the calendar, its glyph in the item's colour. Then come
// Edit E and the icon actions: Clone, Copy (⌘V pastes on the selected day), Colour (an event's own,
// from the swatches Google's event colours fall on) and Delete. A Todoist task's ring completes it,
// and its done check reopens it, a repeating task's only from its latest done occurrence. Google's
// own kinds of event take none of them. Off Calendar (the Today block's card) a page offers the ones
// it can carry out and Open in Calendar. The others aren't drawn. A read-only event (a calendar the
// user can only read, or one of Google's own kinds) says so on its calendar's line, `lock` and
// "Read-only · ‹calendar›" with the reason as its tip. It leaves out what it can't do, and the row
// goes with nothing left.
import type {CalendarColour, CalendarOut, ItemOut, Settings, SubtaskOut} from '@setpoint/shared';
import {EVENT_COLOR_ID_COLOURS} from '@setpoint/shared';
import {useMemo, useState} from 'react';
import type {CSSProperties, MouseEvent as ReactMouseEvent, ReactNode} from 'react';
import {describeTaskRepeat} from '../../../logic/compose.ts';
import {useResource} from '../../../api/client.ts';
import {SETTINGS_PATH} from '../../../api/items.ts';
import {formatOf, readDescription} from '../../../logic/description.ts';
import {attendeesLine, detailWhen, leaveBy, repeatLine} from '../../../logic/detail.ts';
import {openLink, placeLines, placeLink} from '../../../logic/place.ts';
import {pushLine, reminderAnchor, reminderLines} from '../../../logic/reminders.ts';
import {Icon, TaskGlyph} from '../../../ui/Icon.tsx';
import type {IconName} from '../../../ui/glyphs.ts';
import {calendarColourVar, colourWords} from '../../calendarColour.ts';
import {useNow} from '../../clock.ts';
import {useRingColour} from '../Chip.tsx';
import {DescriptionFold} from '../DescriptionText.tsx';
import {Saving} from '../Saving.tsx';
import {subtaskCount, Subtasks} from '../Subtasks.tsx';
import {retryingLine} from '../../../logic/providerWords.ts';
import {useJustDone} from '../done.ts';
import {Burst} from '../../../ui/Burst.tsx';
import {usePushNow} from '../PushDot.tsx';
import type {DetailTarget} from './motion.ts';
import {isDoneOccurrence} from '../../../logic/manipulate.ts';
import {checkingIn, checkInOnTask, checkInWhen, offersCheckIn, openCheckIn, under, useTaskCheckIn} from '../../alfred/CheckInSheet.tsx';

/** The card's icon actions, carried out by the Calendar page, or the ones another page offers. */
export interface DetailActions {
  complete: (task: ItemOut) => void;
  // Checks or reopens one of a task's subtasks. The task itself stays as it is.
  completeSubtask?: (subtask: SubtaskOut) => void;
  // A subtask's failed check, tried again or undone.
  settleSubtask?: (subtask: SubtaskOut, how: 'retry' | 'move-back') => void;
  // A task's subtasks in a new order, every one's id.
  reorderSubtasks?: (task: ItemOut, ids: number[]) => Promise<unknown>;
  // A new subtask at the end of the checklist, one in the editor, and one's menu.
  addSubtask?: (task: ItemOut, title: string) => Promise<unknown>;
  openSubtask?: (subtask: SubtaskOut) => void;
  subtaskMenu?: (event: ReactMouseEvent<HTMLElement>, subtask: SubtaskOut) => void;
  clone?: (item: ItemOut) => void;
  copy?: (item: ItemOut) => void;
  colour?: (item: ItemOut, colour: CalendarColour | null) => void;
  remove?: (item: ItemOut) => void;
  // An overdue task on the phone, its snooze times in the bottom sheet (the banner's).
  snooze?: (task: ItemOut) => void;
  // Off Calendar: the item there, with its card.
  open?: (item: ItemOut) => void;
}

interface DetailContentProps {
  target: DetailTarget;
  timeZone: string;
  actions?: DetailActions;
  onClose: () => void;
  onEdit: () => void;
}

/** Why a read-only item can't change: its calendar is read-only, else it's one of Google's own kinds of event. */
export function readOnlyReason(calendar: CalendarOut | undefined): string {
  return calendar?.writable === false ? 'This calendar is read-only' : 'Google doesn\'t let this kind of event change';
}

function Fact({icon, className, style, children}: {icon: IconName; className?: string; style?: CSSProperties; children: ReactNode}) {
  return <div className={className ? `fact ${className}` : 'fact'} style={style}><Icon name={icon} size={17} />{children}</div>;
}

/** Open: the place's link in a new tab, as `O` does on Calendar. */
function OpenLink({url}: {url: string}) {
  return (
    <a className="btn ghost sm fd-open" href={url} target="_blank" rel="noopener noreferrer" data-hint="o" data-tip={`Open ${url} · O`}>
      <Icon name="open_in_new" size={16} />Open
    </a>
  );
}

export function DetailContent({target, timeZone, actions, onClose, onEdit}: DetailContentProps) {
  const {item, calendar} = target;
  const [picking, setPicking] = useState(false);
  const now = useNow();
  const colour = {'--c': calendarColourVar(item.colour ?? calendar?.colour, item.kind === 'task' ? 'var(--ink3)' : 'var(--cool)')} as CSSProperties;
  const fixed = item.read_only || !actions;
  const act = (run: (one: ItemOut) => void) => () => !fixed && run(item);
  // Without actions (a card that only shows the item) every one is drawn, unavailable. A read-only item leaves them out.
  // A subtask has no Copy, whose paste would make a task of its own.
  // A repeating task's done occurrence has no Edit or Delete.
  const offers = (action: 'clone' | 'copy' | 'colour' | 'remove') => !item.read_only && !(action === 'copy' && item.parent_id !== null) && !(action === 'remove' && isDoneOccurrence(item)) && (!actions || !!actions[action]);
  const complete = item.kind === 'task';
  const acts = !item.read_only || (complete && !actions) || !!actions?.open;
  const leave = leaveBy(item, timeZone, now);
  const attendees = attendeesLine(item.attendees);
  // A dated task without a time counts its reminders from Settings' task time, read only for one.
  const {data: settings} = useResource<Settings>(item.kind === 'task' && !item.due_at && item.reminders.length ? SETTINGS_PATH : null);
  const reminders = reminderLines(item.reminders, reminderAnchor(item, settings?.reminders.task_time ?? null, timeZone), timeZone);
  // The bell at the end of when: what Setpoint will still push for it.
  const push = pushLine(item, usePushNow(item.push), timeZone);
  const place = placeLines(item.place, item.address);
  const link = item.kind === 'event' ? placeLink(item) : null;
  // With no link in its place, the event's own (Google's source.url) has a line of its own.
  const own = link ? null : openLink(item);
  const repeat = repeatLine(item, timeZone);
  // A task's upcoming check-in: a line of its own, and the clock lit, opening it.
  const checkIn = useTaskCheckIn(item);
  // The description, formatted, after who's coming.
  const description = useMemo(() => readDescription(formatOf(item.kind), item.description).blocks, [item.kind, item.description]);
  // A task's card is drawn as the task is on the grid: its ring in
  // its project's colour, struck through once done, at .5 with the spinner while Todoist hasn't
  // confirmed, and Complete landing its done check as everywhere else (done.ts).
  const ring = useRingColour();
  const pending = item.command?.state === 'pending';
  const justDone = useJustDone(item.kind === 'task' ? [item] : []);
  // Subtasks are added to a task Todoist has, of its own (the checklist is one level), and
  // not to a repeating task's done occurrence, a row of its own.
  const addSubtask = item.kind === 'task' && !item.read_only && item.id > 0 && item.parent_id === null && !(item.recurring && item.done)
    && item.command?.kind !== 'item_create' ? actions?.addSubtask : undefined;
  const played = justDone.has(item.key);
  const markClass = `fd-mark${pending ? ' pending' : ''}${played ? ' just-done' : ''}`;
  // With actions, a task's ring completes it, and its done check reopens it, as the
  // Today block's lines and the day pane's rows do, and the phone's Agenda. Without them it's a mark.
  const stuck = !!item.command || (item.done && !item.can_reopen);
  const mark = complete && actions ? (
    <button className={`${markClass} check`} type="button" aria-label={item.done ? 'Reopen' : 'Complete'} aria-disabled={fixed || stuck || undefined}
      data-tip={item.command ? retryingLine(item.command, timeZone) ?? 'Waiting for Todoist' : item.done && !item.can_reopen ? 'Todoist has moved this repeating task on' : item.done ? 'Reopen' : 'Complete'}
      onClick={act(task => !stuck && actions.complete(task))}>
      {item.done ? <TaskGlyph done size={13} /> : <span className="ring" style={ring(item.project)}><Icon name="check" size={11} /></span>}
      {played && <Burst style={ring(item.project)} />}
    </button>
  ) : (
    <span className={markClass}>
      {item.kind === 'event' ? <span className="dot" style={{...colour, width: 10, height: 10}} />
        : item.done ? <TaskGlyph done size={13} /> : <span className="ring" style={ring(item.project)} />}
      {played && <Burst style={ring(item.project)} />}
    </span>
  );
  return (
    <>
      <div className="card-h">
        {mark}
        <span className={`grow fd-title${item.kind === 'task' && item.done ? ' done' : ''}${played ? ' just-done' : ''}`} data-tip={item.title} data-tip-quick>
          {item.kind === 'task' ? <span className="done-tx">{item.title}</span> : item.title}
        </span>
        {pending && <Saving command={item.command} timeZone={timeZone} size={16} />}
        <button className="ibtn sm" aria-label="Close" data-tip="Close · Esc" onClick={onClose}><Icon name="close" size={16} /></button>
      </div>
      <div className="card-b">
        <div className="ink2 num fd-when">
          <span>{detailWhen(item, timeZone)}</span>
          {push && <span className="fd-push" role="img" aria-label={push} data-tip={push}><Icon name="notifications" size={16} /></span>}
        </div>
        {link?.only ? (
          <Fact icon="videocam" className="link">
            <span className="grow"><span className="v fd-place" data-tip={link.url} data-tip-quick>{link.host}</span></span>
            <OpenLink url={link.url} />
          </Fact>
        ) : place && (
          <Fact icon="location_on" className={link ? 'link' : undefined}>
            <span className="grow"><span className="v fd-place">{place.name}</span>{place.address && <span className="ink3 fd-address">{place.address}</span>}</span>
            {link && <OpenLink url={link.url} />}
          </Fact>
        )}
        {own && (
          <Fact icon="link" className="link own">
            <span className="grow"><span className="v fd-link" data-tip={own.url} data-tip-quick>{own.host}</span></span>
            <OpenLink url={own.url} />
          </Fact>
        )}
        {leave && <Fact icon="directions_car" className={leave.state === 'due' ? 'leave due' : 'leave'}><span className="num"><span className="v">{leave.at}</span> · {leave.travel}{leave.buffer && ` + ${leave.buffer}`}</span></Fact>}
        {attendees && <Fact icon="group"><span>{attendees}</span></Fact>}
        {description.length > 0 && <Fact icon="notes" className="description"><DescriptionFold key={item.key} blocks={description} /></Fact>}
        {/* A task with none shows the add row alone where the header would be. */}
        {(item.subtasks.length > 0 || addSubtask) && (
          <div className="fd-subtasks">
            {item.subtasks.length > 0 && <Fact icon="subtask"><span><span className="v">Subtasks</span> <span className="ink3 num">{subtaskCount(item)}</span></span></Fact>}
            <Subtasks task={item} ring={ring(item.project)} timeZone={timeZone} onComplete={item.read_only ? undefined : actions?.completeSubtask} onSettle={actions?.settleSubtask}
              onReorder={item.read_only ? undefined : actions?.reorderSubtasks} onAdd={addSubtask} onOpen={item.read_only ? undefined : actions?.openSubtask} onMenu={actions?.subtaskMenu} />
          </div>
        )}
        {repeat && <Fact icon="repeat"><span>{repeat}</span></Fact>}
        {item.kind === 'task' && item.project && (
          <div className="fact project"><span className="fact-dot"><span className="dot" style={ring(item.project)} /></span><span>{item.project}</span></div>
        )}
        {item.due_string && item.recurring && <Fact icon="repeat"><span>{describeTaskRepeat(item.due_string)}</span></Fact>}
        {checkIn && <Fact icon="schedule" className="check-in"><span className="num">{checkingIn(checkIn)}</span></Fact>}
        {reminders.length > 0 && (
          <Fact icon="notifications">
            <span className="fd-reminders">
              {reminders.map(line => <span key={line.text} className="num">{line.text}{line.quiet && <span className="ink3 fd-offset">{line.quiet}</span>}</span>)}
            </span>
          </Fact>
        )}
        {item.read_only ? (
          <Fact icon="lock" className="cal read-only" style={colour}>
            <span data-tip={readOnlyReason(calendar)}>Read-only · {calendar?.name ?? 'Calendar'}</span>
          </Fact>
        ) : <Fact icon="calendar_today" className="cal" style={colour}><span>{calendar?.name ?? 'Calendar'}</span></Fact>}
      </div>
      {acts && <div className="card-acts">
        {!item.read_only && !isDoneOccurrence(item) && (
          <button className="btn ghost sm" data-hint="e" data-tip="Edit · E" onClick={onEdit}>
            <Icon name="edit" size={16} />Edit<span className="kbd">E</span>
          </button>
        )}
        <span className="grow" />
        {/* A card with no actions keeps a footer Complete, unavailable. */}
        {complete && !actions && (
          <button className={item.done ? 'ibtn sm' : 'ibtn sm affirm'} aria-label={item.done ? 'Reopen' : 'Complete'} aria-disabled
            data-tip={item.command ? retryingLine(item.command, timeZone) ?? 'Waiting for Todoist' : item.done && !item.can_reopen ? 'Todoist has moved this repeating task on' : item.done ? 'Reopen' : 'Complete'}>
            <Icon name={item.done ? 'undo' : 'task_alt'} size={16} />
          </button>
        )}
        {actions?.open && <button className="ibtn sm" aria-label="Open in Calendar" data-tip="Open in Calendar" onClick={() => actions.open!(item)}><Icon name="calendar_month" size={16} /></button>}
        {actions && checkIn ? (
          <button className="ibtn sm on" aria-label="Open check-in" data-tip={`Check-in · ${checkInWhen(checkIn)}`} onClick={() => openCheckIn(checkIn)}><Icon name="schedule" size={16} /></button>
        ) : actions && offersCheckIn(item) && <button className="ibtn sm" aria-label="Check in on this" data-tip="Check in on this" onClick={event => checkInOnTask(item, under(event.currentTarget))}><Icon name="schedule" size={16} /></button>}
        {offers('clone') && <button className="ibtn sm" aria-label="Clone" aria-disabled={fixed || undefined} data-tip="Clone" onClick={act(one => actions!.clone!(one))}><Icon name="control_point_duplicate" size={16} /></button>}
        {offers('copy') && <button className="ibtn sm" aria-label="Copy" aria-disabled={fixed || undefined} data-tip="Copy · ⌘C" onClick={act(one => actions!.copy!(one))}><Icon name="content_copy" size={16} /></button>}
        {offers('colour') && item.kind === 'event' && (
          <button className="ibtn sm" aria-label="Colour" aria-expanded={picking} aria-disabled={fixed || undefined} data-tip="Colour" onClick={() => !fixed && setPicking(!picking)}>
            <span className="dot" style={{...colour, width: 12, height: 12}} />
          </button>
        )}
        {actions?.snooze && <button className="ibtn sm" aria-label="Snooze" data-tip="Snooze" onClick={act(one => actions.snooze!(one))}><Icon name="snooze" size={16} /></button>}
        {offers('remove') && <button className="ibtn sm danger" aria-label="Delete" aria-disabled={fixed || undefined} data-tip="Delete · Del" onClick={act(one => actions!.remove!(one))}><Icon name="delete" size={16} /></button>}
      </div>}
      {picking && (
        <ColourPanel item={item} calendar={calendar} onPick={swatch => {
          setPicking(false);
          if (item.colour !== swatch) actions!.colour!(item, swatch);
        }} />
      )}
    </>
  );
}

/**
 * Colour's swatches: the calendar's own colour, then the ones an event on it can take (its event
 * labels in Google's menu order, or the eleven where Google keeps them from Setpoint), the item's
 * ticked, and a colour of its own the list hasn't got after them. The card's Colour shows them under
 * its actions, the right-click menu's in its place, where a selection's have the colours all their
 * calendars share (`colours`) and nothing ticked (`item` null).
 */
export function ColourPanel({item, calendar, colours, disabled = false, onPick}: {item: Pick<ItemOut, 'colour'> | null; calendar: CalendarOut | undefined; colours?: readonly CalendarColour[]; disabled?: boolean; onPick: (colour: CalendarColour | null) => void}) {
  const own = item ? `${calendar?.name ?? 'Calendar'}'s colour` : 'Each one\'s calendar\'s colour';
  const offered = colours ?? calendar?.event_colours ?? EVENT_COLOR_ID_COLOURS;
  const swatches = item?.colour && !offered.includes(item.colour) ? [...offered, item.colour] : offered;
  return (
    <div className="fd-swatches" role="radiogroup" aria-label="Colour">
      <button role="radio" aria-checked={item?.colour === null} aria-label={own} data-tip={own} disabled={disabled}
        className={`swatch calendar${item?.colour === null ? ' on' : ''}`} style={{'--c': item ? calendarColourVar(calendar?.colour, 'var(--cool)') : 'var(--ink3)'} as CSSProperties}
        onClick={() => onPick(null)} />
      {swatches.map(swatch => (
        <button key={swatch} role="radio" aria-checked={item?.colour === swatch} aria-label={colourWords(swatch)} data-tip={colourWords(swatch)} disabled={disabled} className={`swatch${item?.colour === swatch ? ' on' : ''}`}
          style={{'--c': calendarColourVar(swatch)} as CSSProperties} onClick={() => onPick(swatch)} />
      ))}
    </div>
  );
}
