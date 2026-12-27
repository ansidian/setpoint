// What Alfred does himself, when Settings › Alfred lets him: a proposal he'd have made (propose_item,
// propose_change, complete_task, delete_item) carried out through the command layer the app's own
// Create, Save, check and Delete use, as createItem, updateItem, completeItem and deleteItem. The command and its record (alfred_actions) are one write: a record
// that can't be written leaves no command, and a command refused (a read-only calendar, a bad time)
// leaves no record and falls back to the proposal.
//
// Each action shows in his answer as a line in the past ("Created ‘Dentist’ Tue at 3:00 PM") with its
// command's state: pending, confirmed, or failed with the provider's words, Try again and Move back.
// Its Undo works for as long as it can: a create is deleted, a change is changed back, a completed
// task reopened, through the same commands. A delete has none: it's only ever done after asking. Once the item has changed since (a later change to it, here or at the provider, or
// it's gone), the line says it can no longer be undone. A repeating item's change has no Undo, as the
// calendar has none; a repeat given to a one-off event has one, which leaves its first day. An undo is said to him before the next question, once.
//
// A registered module's fix (a Jobs merge) he applies through the module's own code (registered.ts's
// `fixing`), in the same write as its record, and its Undo is the module's: it works while the
// module says nothing has changed what it would put back. A change to a mail conversation (Done,
// read, pin) is mailActions.ts's, recorded here with the rest.
//
// The record is kept with its chat from the moment it's written, before the answer's turn exists
// (`turn_id` null until then): a stopped or failed answer keeps its actions in a turn of its own, and
// one a restart cut off is kept at start (keepCutOff) with what it did.
import type {ActionUndoState, AnswerActionOut, AnswerFixActionOut, AnswerItemActionOut, AnswerItemOut, ItemChanges, ItemCreateInput, ItemOut, ProposalItemOut, ProposalOut, RecurringScope, SavedPlace} from '@setpoint/shared';
import {itemCreateInput, proposalAction, savedPlaceFor} from '@setpoint/shared';
import {formatOf, readDescription, sourceLine, writeDescription} from '@setpoint/shared/richText';
import {and, asc, eq, gt, inArray, isNull} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {addDays, localDay} from '../domain/time.ts';
import {conflict, notFound, SetpointError} from '../errors.ts';
import {commandPresenter, getCommand} from '../commands/index.ts';
import type {CommandRow} from '../commands/index.ts';
import {completeItem, createItem, deleteItem, updateItem} from '../commands/items.ts';
import {itemDetail, itemsInRange} from '../queries/items.ts';
import {answerItemOf} from './tools.ts';
import {clock, dayWords} from './lineWords.ts';
import {isoNow, noteLive, transaction} from '../store.ts';
import type {Store} from '../store.ts';
import type {StoredFix} from '../db/schema.ts';
import type {AlfredRegistration, Fixing} from './registered.ts';
import {presentMail, undoMail} from './mailActions.ts';

/** Actions a question may take, proposals counted: past it the tool refuses. */
export const MAX_ACTIONS = 10;

type When = Pick<ProposalItemOut, 'kind' | 'all_day' | 'starts_at' | 'start_date' | 'due_date' | 'due_at'>;

/** When an item is, as a line says it: "Tue at 3:00 PM", "Thu", or '' for a task with no date. */
export function whenWords(item: When, timeZone: string, today: string): string {
  if (item.kind === 'task') {
    if (!item.due_date) return '';
    return item.due_at ? `${dayWords(item.due_date, today)} at ${clock(item.due_at, timeZone)}` : dayWords(item.due_date, today);
  }
  if (item.starts_at && !item.all_day) return `${dayWords(localDay(item.starts_at, timeZone), today)} at ${clock(item.starts_at, timeZone)}`;
  return item.start_date ? dayWords(item.start_date, today) : '';
}

const WHEN_KEYS = ['all_day', 'starts_at', 'ends_at', 'start_date', 'end_date', 'due_date', 'due_at'] as const;
const SCOPE_WORDS: Record<RecurringScope, string> = {this: 'this event only', following: 'this and following events', all: 'all events in the series'};
const FIELD_WORDS: Partial<Record<keyof ItemChanges, string>> = {
  place: 'place', address: 'place', description: 'description', reminders: 'reminders', leave_reminder: 'Time to Leave', leave_buffer: 'Time to Leave',
  calendar_id: 'calendar', colour: 'colour', recurrence: 'repeat', repeat: 'repeat', project: 'project', labels: 'labels',
};

/**
 * What a proposal does, as a line: in the past once done ("Created ‘Dentist’ Tue at 3:00 PM", "Moved
 * ‘Dentist’ to Thu at 3:00 PM"), or as he asks to do it ("Create ‘Dentist’ Tue at 3:00 PM").
 */
export function actionLine(proposal: ProposalOut, timeZone: string, today: string, done: boolean): string {
  const {change, close} = proposal;
  if (close) {
    const {item} = close;
    const when = whenWords(item, timeZone, today);
    if (close.kind === 'complete') return `${done ? 'Completed' : 'Complete'} ‘${item.title}’${item.recurring && when ? ` for ${when}` : ''}`;
    // A recurring event's delete says which of its events; a repeating task goes with all its repeats.
    const scope = item.kind === 'event' && item.recurring ? `, ${SCOPE_WORDS[close.scope]}` : item.recurring ? ', and all its repeats' : '';
    return `${done ? 'Deleted' : 'Delete'} ‘${item.title}’${when ? ` ${when}` : ''}${scope}`;
  }
  if (!change) {
    const when = whenWords(proposal.item, timeZone, today);
    return `${done ? 'Created' : 'Create'} ‘${proposal.item.title}’${when ? ` ${when}` : ''}`;
  }
  const keys = Object.keys(change.changes) as (keyof ItemChanges)[];
  const scope = change.item.kind === 'event' && change.item.recurring ? `, ${SCOPE_WORDS[change.scope]}` : '';
  const moved = keys.some(key => (WHEN_KEYS as readonly string[]).includes(key));
  const renamed = keys.includes('title');
  const was = `‘${change.item.title}’`;
  if (moved && !renamed) {
    const when = whenWords(proposal.item, timeZone, today);
    const rest = [...new Set(keys.flatMap(key => FIELD_WORDS[key] ?? []))];
    return `${done ? 'Moved' : 'Move'} ${was} to ${when || 'no date'}${rest.length ? ` and changed its ${rest.join(', ')}` : ''}${scope}`;
  }
  if (renamed && keys.length === 1) return `${done ? 'Renamed' : 'Rename'} ${was} to ‘${proposal.item.title}’${scope}`;
  const fields = [...new Set(keys.flatMap(key => (key === 'title' ? ['title'] : (WHEN_KEYS as readonly string[]).includes(key) ? ['time'] : FIELD_WORDS[key] ?? [])))];
  return `${done ? 'Changed' : 'Change'} ${was}${fields.length ? `: its ${fields.join(', ')}` : ''}${scope}`;
}

/**
 * What the Create button sends for a proposal, as the editor would fill it untouched
 * (web/src/logic/editorDraft.ts, fromProposal then createInput): null when it can't be created as it
 * stands (an event with no day or calendar, a task with no Todoist), which the card's Edit settles.
 * An email's proposal starts its description with "From:" linking to the email in Setpoint's Inbox,
 * on `origin` when known.
 */
export function createInputOf(proposal: ProposalOut, timeZone: string, places: readonly SavedPlace[], origin: string | null): ItemCreateInput | null {
  const item = proposal.item;
  if (proposal.change || proposal.close || !item.title.trim() || item.calendar_id === null) return null;
  const source = proposal.source;
  const url = source?.url?.startsWith('/') ? (origin ? new URL(source.url, origin).href : null) : source?.url ?? null;
  const blocks = [...(source ? sourceLine({subject: source.subject, url}) : []), ...readDescription(formatOf(item.kind), item.description).blocks];
  const description = writeDescription(formatOf(item.kind), blocks);
  const reminders = item.reminders ? {reminders: item.reminders} : {};
  let input: unknown;
  if (item.kind === 'task') {
    const dated = item.due_date !== null;
    input = {
      kind: 'task', calendar_id: item.calendar_id, title: item.title.trim(), all_day: true, starts_at: null, ends_at: null, start_date: null, end_date: null,
      due_date: item.due_date, due_at: dated ? item.due_at : null, time_zone: null, recurrence: null, place: null, address: null, attendees: [], ...reminders,
      leave_reminder: false, leave_buffer: null, project: item.project, colour: null, labels: [], repeat: dated ? item.repeat ?? null : null, description,
    };
  } else {
    const day = item.all_day ? item.start_date : item.starts_at ? localDay(item.starts_at, timeZone) : null;
    if (!day) return null;
    const when = item.all_day || !item.starts_at
      ? {all_day: true, starts_at: null, ends_at: null, start_date: item.start_date ?? day, end_date: item.end_date ?? addDays(day, 1)}
      : {all_day: false, starts_at: item.starts_at, ends_at: item.ends_at ?? new Date(Date.parse(item.starts_at) + 3_600_000).toISOString(), start_date: null, end_date: null};
    const saved = savedPlaceFor(item.place, places);
    const place = saved ? {place: saved.address, address: saved.address} : {place: item.place || null, address: null};
    input = {
      kind: 'event', calendar_id: item.calendar_id, title: item.title.trim(), ...when, due_date: null, due_at: null, time_zone: timeZone,
      recurrence: item.recurrence ?? null, ...place, attendees: [], ...reminders, leave_reminder: Boolean(item.leave_reminder),
      leave_buffer: item.leave_reminder ? item.leave_buffer ?? null : null, project: null, colour: item.colour ?? null, labels: [], repeat: null, description,
    };
  }
  const checked = itemCreateInput.safeParse(input);
  return checked.success ? checked.data : null;
}

/** What Undo checks an item against: the fields as he left them that a provider keeps as sent. */
const KEPT = ['title', 'all_day', 'starts_at', 'ends_at', 'start_date', 'end_date', 'due_date', 'due_at', 'calendar_id'] as const;
type Kept = (typeof KEPT)[number];

function keptOf(item: Pick<ItemOut, Kept>, keys: readonly Kept[] = KEPT): Record<string, unknown> {
  return Object.fromEntries(keys.map(key => [key, item[key]]));
}

const same = (a: unknown, b: unknown) => {
  if (typeof a === 'string' && typeof b === 'string' && /T\d\d:/.test(a) && /T\d\d:/.test(b)) return Date.parse(a) === Date.parse(b);
  return (a ?? null) === (b ?? null);
};

/** An action done: its record and command, and its line. */
export interface ActionDone {
  actionId: number;
  command: CommandRow;
  line: string;
}

/** The question an action was done for: its chat, ask id and question, kept with the record. */
export interface ActionFor {
  conversationId: number;
  askId: string | null;
  question: string;
}

/**
 * Does what a proposal says through the command layer, and records it in the same write. Throws
 * what the command refuses (a read-only calendar, a time that doesn't make sense), recording nothing.
 * `create` is the proposal's Create input (createInputOf).
 */
export function act(store: Store, proposal: ProposalOut, create: ItemCreateInput | null, line: string, done: ActionFor): ActionDone {
  return transaction(store, () => {
    const {change, close} = proposal;
    let command: CommandRow;
    let after: Record<string, unknown> = {};
    let inverse: ItemChanges | null = null;
    if (close?.kind === 'complete') {
      // A repeating task completes its open occurrence, which becomes an item of its own: Undo reopens that.
      command = completeItem(store, close.item.id, true, close.item.recurring ? close.item.due_date : null);
      after = {done: true};
    } else if (close?.kind === 'delete') {
      // As the calendar's own Delete sends it: the occurrence it was asked from, whatever the scope.
      command = deleteItem(store, close.item.id, {scope: close.scope, occurrence_start: close.item.occurrence_start});
    } else if (change) {
      command = updateItem(store, change.item.id, {changes: change.changes, scope: change.scope, occurrence_start: change.item.occurrence_start});
      const keys = KEPT.filter(key => key in change.changes);
      after = keptOf({...change.item, ...change.changes} as ItemOut, keys);
      // The calendar has no Undo for a repeating item's change: nor has this.
      if (!change.item.recurring) inverse = Object.fromEntries(Object.keys(change.changes).map(key => [key, change.item[key as keyof ItemChanges]])) as ItemChanges;
    } else {
      if (!create) throw new SetpointError('not_creatable', 'It can\'t be created as it stands.', 422);
      command = createItem(store, create);
      after = keptOf({...create, calendar_id: create.calendar_id} as unknown as ItemOut);
    }
    const id = store.db.insert(t.alfredActions).values({
      conversationId: done.conversationId, askId: done.askId, question: done.question, kind: proposalAction(proposal), itemKind: proposal.kind,
      itemId: command.targetId, occurrenceStart: change?.item.occurrence_start ?? null, commandId: command.id, line, after, inverse, createdAt: isoNow(store),
    }).returning({id: t.alfredActions.id}).get().id;
    return {actionId: id, command, line};
  });
}

/**
 * Applies a module's fix and records it in the same write. Throws what the module refuses, recording
 * nothing. Returns its record and the applications it touched.
 */
export function actFix(store: Store, fixing: Fixing, fix: StoredFix, line: string, done: ActionFor): {actionId: number; cited: number[]} {
  return transaction(store, () => {
    const kept = fixing.apply(store, fix);
    const actionId = store.db.insert(t.alfredActions).values({
      conversationId: done.conversationId, askId: done.askId, question: done.question, kind: 'fix', itemKind: null, itemId: null,
      commandId: null, line, after: kept, inverse: null, createdAt: isoNow(store),
    }).returning({id: t.alfredActions.id}).get().id;
    return {actionId, cited: kept.cited};
  });
}

type ActionRow = typeof t.alfredActions.$inferSelect;

/** The fixing a fix's record was made by: the registration that has one (Jobs'). */
const fixer = (registered: AlfredRegistration[]) => registered.find(one => one.fixing)?.fixing ?? null;

/** A fix as its line shows it: undone, or as the module says its Undo stands (none without it). */
function presentFix(store: Store, row: ActionRow, registered: AlfredRegistration[]): AnswerFixActionOut {
  const fixing = fixer(registered);
  return {action_id: row.id, kind: 'fix', line: row.line, undo: row.undoneAt ? 'undone' : fixing ? fixing.undoable(store, row.after) : 'changed'};
}

/** Whether an action gave a one-off event its repeat, so its Undo ends the series and leaves its first day. */
const gaveRepeat = (row: ActionRow, item: ItemOut) => row.kind === 'change' && item.kind === 'event' && item.recurrence !== null && row.inverse?.recurrence === null;

/** Whether an action's Undo can work now, as its line shows it. */
function undoState(store: Store, row: ActionRow, command: CommandRow): ActionUndoState {
  // A delete has no Undo: asking first was its confirmation.
  if (row.kind === 'delete') return 'none';
  if (row.undoCommandId !== null) return 'undone';
  if (command.state !== 'confirmed') return 'waiting';
  if (row.kind === 'change' && row.inverse === null) return 'repeating';
  // A later change to the item, here or by a later answer, wins.
  const later = store.db.select({id: t.commands.id}).from(t.commands)
    .where(and(eq(t.commands.target, 'item'), eq(t.commands.targetId, row.itemId!), gt(t.commands.id, command.id))).get();
  if (later) return 'changed';
  let item: ItemOut;
  try {
    item = itemDetail(store, row.itemId!);
  } catch {
    return 'changed';
  }
  if (row.kind === 'complete') {
    // Todoist moved a repeating task on past it, or it was reopened since.
    if (!item.done || !item.can_reopen) return 'changed';
    // A repeating task Todoist didn't say how it repeats reopens in Todoist only.
    return item.recurring && !item.due_string ? 'repeating' : 'ready';
  }
  if (gaveRepeat(row, item)) {
    // How an all-day event repeats can't be changed here.
    if (item.all_day) return 'repeating';
    // An occurrence changed or deleted on its own since would go with the series.
    if (store.db.select({id: t.items.id}).from(t.items).where(eq(t.items.recurringItemId, item.id)).get()) return 'changed';
  }
  return Object.entries(row.after).every(([key, value]) => same(item[key as Kept], value)) ? 'ready' : 'changed';
}

/**
 * The item an action's line opens, as the calendar has it now (a completed task is still there): an
 * occurrence changed alone is an item of its own; one changed with the series is found by its start.
 * None for a delete, an undone create, or one gone.
 */
function opened(store: Store, row: ActionRow): AnswerItemOut | null {
  if (row.kind === 'delete' || (row.kind === 'create' && row.undoCommandId !== null)) return null;
  try {
    // An item of its own (an occurrence changed alone is one), else the series' occurrence by its start.
    const item = itemDetail(store, row.itemId!);
    const own = store.db.select({series: t.items.recurringItemId}).from(t.items).where(eq(t.items.id, item.id)).get()!.series !== null;
    if (!row.occurrenceStart || own || !item.recurrence) return answerItemOf(item, store.timeZone);
    const day = localDay(row.occurrenceStart, store.timeZone);
    const occurrence = itemsInRange(store, addDays(day, -1), addDays(day, 2)).items.find(one => one.id === row.itemId && one.occurrence_start === row.occurrenceStart);
    return occurrence ? answerItemOf(occurrence, store.timeZone) : null;
  } catch {
    return null;
  }
}

/**
 * A turn's actions as its answer shows them, in the order he did them. `registered` are the modules
 * registered with Alfred, whose fixes' Undo they say.
 */
export function presentActions(store: Store, turnId: number, registered: AlfredRegistration[] = []): AnswerActionOut[] {
  const rows = store.db.select().from(t.alfredActions).where(eq(t.alfredActions.turnId, turnId)).orderBy(asc(t.alfredActions.id)).all();
  if (!rows.length) return [];
  const presentCommand = commandPresenter(store);
  const commands = new Map(store.db.select().from(t.commands)
    .where(inArray(t.commands.id, rows.flatMap(row => [...(row.commandId ? [row.commandId] : []), ...(row.undoCommandId ? [row.undoCommandId] : [])]))).all().map(row => [row.id, row]));
  return rows.map((row): AnswerActionOut => {
    if (row.kind === 'fix') return presentFix(store, row, registered);
    if (row.kind === 'mail') return presentMail(store, row);
    const command = commands.get(row.commandId!)!;
    const undo = row.undoCommandId ? commands.get(row.undoCommandId) ?? null : null;
    return {
      action_id: row.id, kind: row.kind, item_kind: row.itemKind!, item_id: row.itemId!, line: row.line,
      command: presentCommand(command), undo: undoState(store, row, command), undo_command: undo ? presentCommand(undo) : null,
      item: opened(store, row),
    } satisfies AnswerItemActionOut;
  });
}

/** One action as its answer shows it. */
export function presentAction(store: Store, actionId: number, registered: AlfredRegistration[] = []): AnswerActionOut {
  const row = store.db.select().from(t.alfredActions).where(eq(t.alfredActions.id, actionId)).get();
  if (!row?.turnId) throw notFound('No such action.');
  return presentActions(store, row.turnId, registered).find(one => one.action_id === actionId)!;
}

/**
 * POST /api/alfred/actions/:id/undo: a create deleted, a change changed back, as its own command, a
 * fix put back by its module, or a conversation's Done, read state or pin put back, recorded with the action in the same write. Refused (409
 * not_undoable) once it can't work.
 */
export function undoAction(store: Store, actionId: number, registered: AlfredRegistration[] = []): AnswerActionOut {
  transaction(store, () => {
    const row = store.db.select().from(t.alfredActions).where(eq(t.alfredActions.id, actionId)).get();
    if (!row?.turnId) throw notFound('No such action.');
    if (row.kind === 'mail') {
      undoMail(store, row);
      return;
    }
    if (row.kind === 'fix') {
      const fixing = fixer(registered);
      const state = presentFix(store, row, registered).undo;
      if (state === 'undone') throw conflict('not_undoable', 'That was already undone.');
      if (state === 'changed' || !fixing) throw conflict('not_undoable', 'It has changed since, so it can no longer be undone.');
      fixing.undo(store, row.after);
      store.db.update(t.alfredActions).set({undoneAt: isoNow(store)}).where(eq(t.alfredActions.id, row.id)).run();
      noteLive(store, {type: 'alfred', conversations: [row.conversationId], check_ins: []});
      return;
    }
    const state = undoState(store, row, getCommand(store, row.commandId!));
    if (state === 'undone') throw conflict('not_undoable', 'That was already undone.');
    if (state === 'waiting') throw conflict('not_undoable', 'It isn’t done yet, so there’s nothing to undo.');
    if (state === 'repeating') throw conflict('not_undoable', row.kind === 'complete' ? 'This repeating task reopens in Todoist, not here.' : 'A repeating item’s change can’t be undone here.');
    if (state === 'none') throw conflict('not_undoable', 'A delete can’t be undone.');
    if (state === 'changed') throw conflict('not_undoable', 'It has changed since, so it can no longer be undone.');
    const itemId = row.itemId!;
    const item = itemDetail(store, itemId);
    // A repeat comes off a series as a whole, from its first day.
    const from: {scope: RecurringScope; occurrence_start: string | null} = gaveRepeat(row, item) ? {scope: 'all', occurrence_start: item.starts_at} : {scope: 'this', occurrence_start: null};
    const command = row.kind === 'create' ? deleteItem(store, itemId, {scope: 'all', occurrence_start: null})
      : row.kind === 'complete' ? completeItem(store, itemId, false)
        : updateItem(store, itemId, {changes: row.inverse!, ...from});
    store.db.update(t.alfredActions).set({undoCommandId: command.id}).where(eq(t.alfredActions.id, row.id)).run();
    noteLive(store, {type: 'alfred', conversations: [row.conversationId], check_ins: []});
  });
  return presentAction(store, actionId, registered);
}

/** What the next question says first: what the user undid since he last heard, each once (and marks it said). */
export function undoneLines(store: Store, conversationId: number): {line: string; ids: number[]} {
  const rows = store.db.select().from(t.alfredActions)
    .where(and(eq(t.alfredActions.conversationId, conversationId), eq(t.alfredActions.noted, false))).all()
    .filter(row => row.undoCommandId !== null || row.undoneAt !== null);
  if (!rows.length) return {line: '', ids: []};
  const what = rows.map(row => `${row.line.charAt(0).toLowerCase()}${row.line.slice(1)}`);
  return {line: `The user pressed Undo on what you did: ${what.join('; ')}. ${rows.length === 1 ? 'It was' : 'Those were'} put back as before.`, ids: rows.map(row => row.id)};
}

/** Marks the undos said, inside the write that keeps the answer. */
export function undoneNoted(store: Store, ids: number[]) {
  if (ids.length) store.db.update(t.alfredActions).set({noted: true}).where(inArray(t.alfredActions.id, ids)).run();
}

/** Gives a kept turn the actions its question did. */
export function actionsKept(store: Store, actionIds: number[], turnId: number) {
  if (actionIds.length) store.db.update(t.alfredActions).set({turnId}).where(inArray(t.alfredActions.id, actionIds)).run();
}

/** Said before the next question after an answer that failed part way, having done something: what stands. */
export const failedNote = (lines: string[]) =>
  `Your last answer failed part way through, after you had done this, which stands and the user can see: ${lines.join('; ')}. Nothing else from it was kept.`;

/**
 * On start: actions a restart cut off before their answer was kept, each question's kept as a failed
 * turn of its own with what it did, so its record and its Undo stay.
 */
export function keepCutOff(store: Store) {
  const rows = store.db.select().from(t.alfredActions).where(isNull(t.alfredActions.turnId)).orderBy(asc(t.alfredActions.id)).all();
  const byQuestion = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.conversationId} ${row.askId ?? `#${row.id}`}`;
    byQuestion.set(key, [...(byQuestion.get(key) ?? []), row]);
  }
  for (const group of byQuestion.values()) {
    const first = group[0]!;
    transaction(store, () => {
      const turn = store.db.insert(t.alfredTurns).values({
        conversationId: first.conversationId, at: first.createdAt, question: first.question, answer: null, emphasis: [], sourceIds: [], searched: [], proposals: [], failed: true,
      }).returning({id: t.alfredTurns.id}).get();
      actionsKept(store, group.map(row => row.id), turn.id);
      const thread = store.db.select({transcript: t.alfredConversations.transcript}).from(t.alfredConversations).where(eq(t.alfredConversations.id, first.conversationId)).get();
      if (thread) store.db.update(t.alfredConversations).set({transcript: {...thread.transcript, note: failedNote(group.map(row => row.line))}}).where(eq(t.alfredConversations.id, first.conversationId)).run();
    });
  }
}
