// The proposal card (board 08): an event or task pre-filled from the email, as
// Calendar's editor draws it: the parsed line with the email's title in it as words, the
// date and times, place, calendar or project, labels, reminders and repeat, each field the email
// gave marked "from the email", and the conflict line, worked out again as the day and time change.
// Nothing is created until the user presses Create, which sends the draft through the command layer.
// The card waits at .5 until the provider confirms, and a failure stays in the card with the
// provider's words. Alfred's change to an existing item is the editor on that item, his changes
// filled in and marked: Save sends only what differs from the item, as Calendar's editor does.
//
// Opened from the reader, a confirmed Create hands the new item's id to the reader (`onCreated`),
// which shows its detail in the card's place (CreatedItem.tsx), once the item has been read.
//
// In Alfred's answer it opens from his proposal chip's Edit (ProposalChip.tsx), and Cancel goes back to it.
// A new task's has Remind me instead (`onRemind`) beside Create while it's still a one-off task with a
// day: the reminder is set with its title and time as edited, waiting in the card as Create does,
// and the answer shows it in the card's place.
//
// Opened from the reader, the model's prefill may be on its way (`fill`): the fields wait locked
// under skeletons, then fill with its answer, or unlock as the rules filled them with a red line in
// the head saying the prefill didn't come.
import type {CalendarOut, CommandOut, ItemChanges, ItemCreateInput, ItemOut, ProposalOut, ProposalReminderInput, RecurringScope} from '@setpoint/shared';
import {useRef, useState} from 'react';
import {getJson, refresh, setCached, useResource} from '../../api/client.ts';
import {CALENDARS_PATH, createSettled, itemPath, TODOIST_PROJECTS_PATH, updateSettled} from '../../api/items.ts';
import {localDate} from '../../logic/format.ts';
import {failedLine, prefillMissLine} from '../../logic/search.ts';
import type {PrefillMiss} from '../../logic/search.ts';
import {Editor} from '../calendar/Editor.tsx';
import {showToast} from '../toast.ts';
import {foldAway} from '../fold.ts';

const NO_ITEMS = () => [];
const nothing = () => {};

export function ProposalCard({proposal, now, timeZone, onClose, onCancel, onActed, onRemind, onCreated, inAnswer = false, fill = null}: {
  proposal: ProposalOut;
  // The reader's prefill: on its way, or why it didn't come. Null when it's in or there's none.
  fill?: 'waiting' | PrefillMiss | null;
  now: number;
  timeZone: string;
  // The reader's card closes through the reader. One in an answer closes itself.
  onClose?: () => void;
  inAnswer?: boolean;
  // Cancel and Esc, when they go back to something rather than close (an answer's chip, after Edit).
  onCancel?: () => void;
  // In an answer: its Create or Save went through.
  onActed?: () => void;
  // In an answer, a new task's: sets it as a reminder instead. Throws with its words when refused.
  onRemind?: (input: ProposalReminderInput) => Promise<void>;
  // In the reader: its Create went through, the new item read. The reader takes the card away.
  onCreated?: (id: number) => void;
}) {
  // Its pickers offer only the calendars listed in Settings › Calendar.
  const calendars = useResource<CalendarOut[]>(CALENDARS_PATH).data?.filter(calendar => calendar.listed);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  if (closed) return null;
  // Closed (Cancel, Esc, Create), it folds away (app/fold.ts).
  const close = () => {
    foldAway(form.current);
    if (onClose) onClose();
    else setClosed(true);
  };

  /**
   * Create or Save through the command layer, waiting in the card until the provider confirms. A
   * create from the reader (`made`, its title) then reads the new item, still waiting, so its detail
   * takes the place at once. A task with no date isn't on the calendar to read: the card closes and
   * the toast says it was made.
   */
  async function send(command: () => Promise<CommandOut>, done: () => void = () => {}, made: string | null = null) {
    if (pending) return;
    setPending(true);
    setFailed(null);
    let settled: CommandOut | null = null;
    try {
      settled = await command();
    } catch (error) {
      setFailed((error as Error).message);
    }
    const read = made !== null && onCreated && settled && settled.state !== 'failed'
      ? await getJson<ItemOut>(itemPath(settled.target_id)).catch(() => null)
      : null;
    setPending(false);
    if (!settled) return;
    if (settled.state === 'failed') {
      setFailed(failedLine(settled.provider, settled.provider_message));
      return;
    }
    done();
    if (read && onCreated) {
      setCached(itemPath(read.id), read);
      onCreated(read.id);
      return;
    }
    if (made !== null && onCreated) showToast(`Created ${made}`);
    // Otherwise the card closing is the answer: to a save, and to a create in Alfred's answer, which lists it.
    close();
    onActed?.();
  }
  const create = (input: ItemCreateInput) => send(() => createSettled(input), () => input.create_project && void refresh(TODOIST_PROJECTS_PATH), input.title);
  const save = (item: ItemOut, changes: ItemChanges, scope: RecurringScope) =>
    send(() => updateSettled(item.id, {changes, scope, occurrence_start: item.occurrence_start}));
  const change = proposal.change;
  // The reminder set, the answer shows it in the card's place; refused, the card says why.
  async function remind(input: ProposalReminderInput) {
    if (pending || !onRemind) return;
    setPending(true);
    setFailed(null);
    try {
      await onRemind(input);
    } catch (error) {
      setFailed((error as Error).message);
    }
    setPending(false);
  }

  return (
    <Editor open={{kind: proposal.kind, date: localDate(now, timeZone), ...(change ? {item: change.item, change} : {})}} calendars={calendars} today={localDate(now, timeZone)} timeZone={timeZone}
      dayItems={NO_ITEMS} handed={false} onPreview={nothing} onCreate={input => void create(input)} onSave={(item, changes, scope) => void save(item, changes, scope)} onDelete={nothing} onClose={onCancel ?? close}
      card={{proposal, pending, failed, quiet: inAnswer, form, filling: fill === 'waiting', missed: fill && fill !== 'waiting' ? prefillMissLine(fill) : null,
        ...(onRemind ? {onRemind: (input: ProposalReminderInput) => void remind(input)} : {})}} />
  );
}
