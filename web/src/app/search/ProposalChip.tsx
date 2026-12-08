// Alfred's proposal in his answer: a compact chip that says what, when and where (the calendar, or a
// task's project), with the conflict line the server worked out, and Create (or Save) to approve it as
// it stands. Edit opens the full proposal card in its place on the desktop (ProposalCard.tsx), its
// Cancel coming back to the chip, and the editor sheet on the phone. A change to an existing item
// says what it was and, for a recurring event, which of its events change. Create and Save wait in
// the chip until the provider confirms, then it folds away, as the card does; a failure stays in it
// with the provider's words. The reader's Add to calendar keeps the full card. What Alfred set beyond
// the title, day, times and place shows on one muted line under the place (his repeat, reminders and
// Time to Leave), and a change's was-line under it, struck; the calendar he named is its home. A
// Create or Save that goes through, here or after Edit, is recorded (`onActed`), and a chip acted on
// elsewhere (the phone's sheet) is gone (`done`).
//
// A proposal to complete a task or delete an event or task (`close`) says what and when, with
// Complete or Delete and no Edit: pressing it does it at once, without the calendar's held Undo,
// since the press is the confirmation. A recurring event's delete says which of its events.
//
// A new task from the user's words with a day (offersReminder) also has Remind me instead
// (`onRemind`), here, on its card and on the phone's sheet: it sets the reminder at the proposal's
// day and time with its title, as they stand, and creates no task. The answer then shows the
// reminder in the chip's place. Its moment already past, it's greyed out ("Already passed"), and a
// failure stays in the chip with its words, as Create's does.
import {setProject, TODOIST_COLOURS} from '@setpoint/shared';
import {useLitSet} from '../calendar/sets.ts';
import type {CalendarOut, CommandOut, ProposalOut, ProposalReminderInput, RecurringScope, Settings, TodoistProjectOut} from '@setpoint/shared';
import {useRef, useState} from 'react';
import type {CSSProperties} from 'react';
import {useResource} from '../../api/client.ts';
import {CALENDARS_PATH, closeSettled, createSettled, SETTINGS_PATH, TODOIST_PROJECTS_PATH, updateSettled} from '../../api/items.ts';
import {detailWhen} from '../../logic/detail.ts';
import {createInput, emptyDraft, fromProposal} from '../../logic/editorDraft.ts';
import {localDate} from '../../logic/format.ts';
import {failedLine, proposalHome, proposalSummary, REMIND_INSTEAD, reminderInput, reminderPassed} from '../../logic/search.ts';
import {Icon} from '../../ui/Icon.tsx';
import {calendarColourVar} from '../calendarColour.ts';
import {foldAway} from '../fold.ts';
import {openEditorSheet, openProposalSheet} from '../phone/EditorSheet.tsx';
import {ProposalCard} from './ProposalCard.tsx';

const SCOPE_WORDS: Record<RecurringScope, string> = {this: 'This event only', following: 'This and following events', all: 'All events in the series'};

export function ProposalChip({proposal, now, timeZone, phone = false, done = false, onActed, onRemind}: {
  proposal: ProposalOut;
  now: number;
  timeZone: string;
  phone?: boolean;
  done?: boolean;
  onActed?: () => void;
  // Offered (a new task with a day): sets it as a reminder instead. Throws with its words when refused.
  onRemind?: (input: ProposalReminderInput) => Promise<void>;
}) {
  const task = proposal.kind === 'task';
  const {change, close} = proposal;
  const {data: calendars} = useResource<CalendarOut[]>(CALENDARS_PATH);
  const {data: settings} = useResource<Settings>(task ? SETTINGS_PATH : null);
  const {data: projects} = useResource<TodoistProjectOut[]>(task ? TODOIST_PROJECTS_PATH : null);
  const lit = useLitSet();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  const host = useRef<HTMLElement>(null);
  const today = localDate(now, timeZone);
  if (closed || done) return null;
  if (editing && !phone) return <ProposalCard proposal={proposal} now={now} timeZone={timeZone} inAnswer onCancel={() => setEditing(false)} onActed={onActed} onRemind={onRemind} />;

  const defaultProject = setProject(lit, projects ?? [], settings?.todoist.default_project ?? null);
  const home = proposalHome(proposal.item, calendars, defaultProject, lit);
  // An event's calendar colour, a task's Todoist project's (its dot clamped as a ring's is).
  const projectColour = task && home ? projects?.find(one => one.name === home.name)?.colour : undefined;
  const dot = {'--c': projectColour ? TODOIST_COLOURS[projectColour] : calendarColourVar(home?.colour)} as CSSProperties;
  // What Create sends: the card's own draft of the proposal, untouched. An event with no day yet has none, so it's Edit only.
  const todoist = calendars?.find(one => one.provider === 'todoist')?.id ?? null;
  const input = change || close ? null : createInput(fromProposal(emptyDraft(proposal.kind, today), {proposal, reminders: null, newProject: false}, timeZone), timeZone, todoist);
  const canApprove = Boolean(change) || Boolean(close) || (input !== null && (!task || todoist !== null));

  async function approve() {
    if (pending || !canApprove) return;
    setPending(true);
    setFailed(null);
    let settled: CommandOut | null = null;
    try {
      settled = close
        ? await closeSettled(close.item.id, {kind: close.kind, scope: close.scope, occurrence_start: close.item.occurrence_start, due_date: close.item.due_date, recurring: close.item.recurring})
        : change
          ? await updateSettled(change.item.id, {changes: change.changes, scope: change.scope, occurrence_start: change.item.occurrence_start})
          : await createSettled(input!);
    } catch (error) {
      setFailed((error as Error).message);
    }
    setPending(false);
    if (!settled) return;
    if (settled.state === 'failed') setFailed(failedLine(settled.provider, settled.provider_message));
    else {
      // The chip folding away is the answer: an approval says nothing.
      foldAway(host.current);
      setClosed(true);
      onActed?.();
    }
  }
  // Set as a reminder instead: the chip waits, then the answer shows the reminder in its place.
  const day = proposal.item.due_date;
  const passed = day !== null && reminderPassed(day, proposal.item.due_at, now, timeZone);
  async function remind() {
    if (pending || !onRemind || day === null || passed) return;
    setPending(true);
    setFailed(null);
    try {
      await onRemind(reminderInput(proposal.item.title, day, proposal.item.due_at));
    } catch (error) {
      setFailed((error as Error).message);
    }
    setPending(false);
  }
  const edit = () => {
    if (!phone) setEditing(true);
    else if (change) openEditorSheet({kind: proposal.kind, date: today, item: change.item, change, onActed});
    else openProposalSheet(proposal, today, timeZone, onActed, onRemind);
  };

  const wasTitle = change && change.changes.title !== undefined ? change.item.title : null;
  const wasWhen = change && detailWhen(change.item, timeZone) !== detailWhen(proposal.item, timeZone) ? detailWhen(change.item, timeZone) : null;
  const {conflict} = proposal;
  const summary = proposalSummary(proposal, timeZone);
  // A change of calendar says where it was, struck.
  const wasHome = change && change.changes.calendar_id !== undefined ? proposalHome(change.item, calendars, null)?.name ?? null : null;
  const label = close ? `Proposal: ${close.kind} ${task ? 'task' : 'event'}` : change ? `Proposal: change ${task ? 'task' : 'event'}` : task ? 'Proposal: add as task' : 'Proposal: add to calendar';
  const action = close ? (close.kind === 'complete' ? 'Complete' : 'Delete') : change ? 'Save' : task ? 'Create task' : 'Create event';
  return (
    <section ref={host} className={`prop in-answer chip-prop${phone ? ' ph-prop' : ''}${pending ? ' pending' : ''}`} aria-label={label}>
      <div className="card-h">
        <span style={{color: calendarColourVar(home?.colour)}}><Icon name={task ? 'task_alt' : 'event'} size={16} /></span>
        <span className="card-title">Proposal</span>
        {proposal.from_email.length > 0 && <span className="card-sub">· from this email</span>}
        {change && <span className="card-sub">· a change</span>}
        {close && <span className="card-sub">· {close.kind === 'complete' ? 'complete' : 'delete'}</span>}
      </div>
      <div className="card-b">
        {/* What it becomes leads; what it was sits under each changed line, quieter and struck. */}
        <div className="chip-what">{proposal.item.title}</div>
        {wasTitle && <div className="chip-was">{wasTitle}</div>}
        <div className="chip-when num">{detailWhen(proposal.item, timeZone)}</div>
        {wasWhen && <div className="chip-was num">{wasWhen}</div>}
        <div className="chip-meta">
          {change && change.item.kind === 'event' && change.item.recurring && <div>{SCOPE_WORDS[change.scope]}</div>}
          {close?.kind === 'delete' && close.item.recurring && <div>{close.item.kind === 'event' ? SCOPE_WORDS[close.scope] : 'The task and all its repeats'}</div>}
          {(home || proposal.item.place) && (
            <div className="chip-home">
              {home && <><span className={task ? 'dot todoist' : 'dot'} style={dot} /><span>{home.name}</span></>}
              {proposal.item.place && <span className="chip-place">{home ? '· ' : ''}{proposal.item.place}</span>}
            </div>
          )}
          {wasHome && <div className="chip-was">{wasHome}</div>}
          {summary && <div className="chip-sum">{summary.now}</div>}
          {summary?.was && <div className="chip-was">{summary.was}</div>}
          {conflict && (
            <div className={conflict.free ? 'conflict free' : 'conflict'}>
              <Icon name={conflict.free ? 'check_circle' : 'layers'} size={16} />{conflict.label}
            </div>
          )}
        </div>
        {failed && <div className="failed-line"><Icon name="error" size={16} />{failed}</div>}
        <div className="chip-acts">
          {canApprove && (
            <button type="button" className="btn" disabled={pending} onClick={() => void approve()}>
              {pending && <span className="spin"><Icon name="progress_activity" size={16} /></span>}{action}
            </button>
          )}
          {onRemind && day !== null && (
            <button type="button" className="btn quiet" disabled={pending} aria-disabled={passed || undefined} data-tip={passed ? 'Already passed' : undefined} onClick={() => void remind()}>
              {REMIND_INSTEAD}
            </button>
          )}
          {!close && <button type="button" className={canApprove ? 'btn quiet' : 'btn'} disabled={pending} onClick={edit}>Edit</button>}
        </div>
      </div>
    </section>
  );
}
