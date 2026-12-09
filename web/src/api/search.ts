// Search, Alfred and proposals (shared/src/api/search.ts has the routes). None of these is cached,
// because a search, an answer and a proposal belong to the screen that asked for them. Create is
// the one change here. It is a command: pending until its provider confirms it, failed with the
// provider's words.
import type {AnswerActionOut, AnswerOut, AskContext, AskEvent, AskPauseOut, AskStep, CalendarSearchChip, ConversationOut, CalendarSearchOut, ItemKind, ProposalOut, ProposalPrefillOut, SearchChip, SearchOut, SearchRead, SearchSent, SearchSuggestOut, FixProposalOut, CheckInOut, CheckInPatchInput, CheckInSheetInput, CommandOut, MarkDoneUndoInput, AnswerDraftOut, DraftRestoredInput, AnswerCheckInOut, ProposalReminderInput} from '@setpoint/shared';
import {afterPending, ApiFailure, getJson, sendJson, sendNow, setCached, streamJson} from './client.ts';
import {refreshItems} from './items.ts';

export const SETTINGS_PATH = '/settings';

export interface SearchQuery {
  text: string;
  chips: SearchChip[];
  // A suggestion's chips, kept or what they left out.
  read?: SearchRead;
  // With `read`: the words as typed, which rank and which the chips' "more" number counts from.
  typed?: string;
  // A later page of the same search, or with `limit` its pages so far again (a kept search back on screen).
  page?: {search_id: number; offset: number; limit?: number};
  // Where it's searched from: the Inbox's with sent mail too, Sent's with sent mail only, in an account.
  scope?: SearchScope;
}

/** What a search covers besides its words: sent mail, and one account. The phone asks for neither. */
export interface SearchScope {
  sent?: SearchSent;
  account_id?: number;
}

export const searchMail = ({text, chips, read, typed, page, scope}: SearchQuery) =>
  sendJson<SearchOut>('POST', '/search', {text, chips, ...(read ? {read} : {}), ...(typed === undefined ? {} : {typed}), ...(page ?? {}), ...scope});

/**
 * A suggestion for the field's exact text. Without `model` it is the grammar's date alone. With
 * `model` it adds a reading too, the only way a search reaches a model. `signal` drops it once the
 * text has moved on.
 */
export const searchSuggestion = ({text, chips}: Pick<SearchQuery, 'text' | 'chips'>, model: boolean, signal: AbortSignal) =>
  sendJson<SearchSuggestOut>('POST', '/search/suggestion', {text, chips, model}, {signal});

/** The search log: a suggestion on screen, or accepted, so suggestions can be judged. */
export const searchSuggestionLog = (id: number, event: 'shown' | 'accepted', searchId?: number) =>
  sendJson<void>('POST', '/search/suggestion-log', {id, event, ...(searchId === undefined ? {} : {search_id: searchId})});

/** The search log: a chip the user took off a search, so a wrong reading can be seen. */
export const searchChipRemoved = (searchId: number, chip: SearchChip) => sendJson<void>('POST', '/search/chip-removed', {search_id: searchId, chip});

/** The calendar's search. A later page passes the last one's `next_offset`. Not logged. */
export const searchCalendar = ({text, chips, offset, hidden = false}: {text: string; chips: CalendarSearchChip[]; offset: number; hidden?: boolean}) =>
  sendJson<CalendarSearchOut>('POST', '/calendar/search', {text, chips, ...(offset ? {offset} : {}), ...(hidden ? {hidden} : {})});

/** The search log: which result the user opened, and where it was in the list. */
export const searchOpened = (searchId: number, messageId: number, position: number) =>
  sendJson<void>('POST', '/search/opened', {search_id: searchId, message_id: messageId, position});

/** What a question hears while Alfred works: each step of his trail, and his answer's words so far. */
export interface AskHeard {
  step: (step: AskStep) => void;
  words: (text: string) => void;
  // A pause for Allow or Deny, and its end however it ended.
  paused?: (pause: AskPauseOut) => void;
  resumed?: (pauseId: number) => void;
}

/**
 * A question, answered as Alfred writes it. A follow-up names its conversation, and Ask about this
 * email names the email. A new chat asked in a tab of Alfred's window (`tab`) opens as a tab on every
 * device with its first answer. A follow-up sent by pressing one of the latest answer's choices says
 * so (`choice`). It resolves to the answer, a stopped one too, or fails with the server's words.
 */
export async function askAlfred(question: string, {conversation, message, context, fix, ask, tab, choice}: {conversation?: number | null; message?: number | null; context?: AskContext | null; fix?: ShownFix | null; ask?: string; tab?: boolean; choice?: boolean} = {}, heard?: AskHeard): Promise<AnswerOut> {
  let answer: AnswerOut | null = null;
  await streamJson<AskEvent>('/alfred/ask', {
    question, ...(conversation ? {conversation_id: conversation} : {}), ...(message ? {message_id: message} : {}), ...(context ? {context} : {}), ...(conversation && fix ? {fix} : {}), ...(ask ? {ask_id: ask} : {}), ...(tab && !conversation ? {tab: true} : {}), ...(conversation && choice ? {choice: true} : {}),
  }, event => {
    if (event.type === 'step') heard?.step(event.step);
    else if (event.type === 'words') heard?.words(event.text);
    else if (event.type === 'paused') heard?.paused?.(event.pause);
    else if (event.type === 'resumed') heard?.resumed?.(event.pause_id);
    else if (event.type === 'answer') answer = event.answer;
    else throw new ApiFailure(event.status, event.error.code, event.error.message, event.error.details);
  });
  if (!answer) throw new ApiFailure(0, 'unreachable', 'Lost Setpoint while it answered');
  return answer;
}

/** Stops the question on its way, by the id the page gave it: the answer comes back marked stopped. */
export const stopAlfred = (ask: string) => sendNow<void>('POST', `/alfred/asks/${ask}/stop`);

/** Allow or Deny for the pause the question waits at: one no longer waiting is left be. */
export const answerAlfredPause = (ask: string, pauseId: number, allow: boolean, ticked?: number[]) => sendNow<void>('POST', `/alfred/asks/${ask}/pause`, {pause_id: pauseId, allow, ...(ticked ? {ticked} : {})});

/** A thread's fix on screen, by its turn and place in it. */
export interface ShownFix {
  turn_id: number;
  index: number;
}

/** A thread so far, read back after a reload, with whether the server has ended it. No model call. */
export const alfredConversation = (id: number) => getJson<ConversationOut>(`/alfred/conversations/${id}`);

/** An answer's proposal was created or saved: a later one in the thread leaves it be. */
export const alfredActed = (turnId: number, index: number) => sendJson<void>('POST', '/alfred/acted', {turn_id: turnId, index});

/** A new task's proposal set as a reminder instead of created: the reminder, as the answer's check-in card shows it. */
export const proposalReminder = (turnId: number, index: number, input: ProposalReminderInput) =>
  sendJson<AnswerCheckInOut>('POST', `/alfred/turns/${turnId}/proposals/${index}/reminder`, input);

/** An answer's fix was applied (or undone): the next question says so. */
export const alfredFixActed = (turnId: number, index: number, acted: boolean) => sendJson<void>('POST', '/alfred/acted', {turn_id: turnId, index, fix: true, acted});

/** An answer's mail proposal was applied (or undone): the next question says so. */
export const alfredMailActed = (turnId: number, index: number, acted: boolean) => sendJson<void>('POST', '/alfred/acted', {turn_id: turnId, index, mail: true, acted});

/** What a fix's route answers: its Undo's token, when it has one. */
export interface FixApplied {
  undo?: number;
}

/** Apply: the fix's own route (a registered module's, such as Jobs' merge), as the proposal names it. */
export const applyFix = (fix: FixProposalOut) => sendJson<FixApplied>('POST', fix.apply.path, fix.apply.body ?? undefined);

/** The toast's Undo of an applied fix: its route with the token the apply answered. */
export async function undoFix(fix: FixProposalOut, applied: FixApplied): Promise<void> {
  if (!fix.undo || applied.undo === undefined) throw new Error('That can no longer be undone.');
  await sendJson<unknown>('POST', fix.undo.replace('{undo}', String(applied.undo)));
}

/** Add to calendar / Add as task: the item pre-filled from the email, created by nothing. */
export const proposeFromMessage = (messageId: number, kind: ItemKind) => sendJson<ProposalOut>('POST', '/proposals/from-message', {message_id: messageId, kind});

/** The same proposal with its fields read from the email by a model, or why there was no call. */
export const prefillFromMessage = (messageId: number, kind: ItemKind) => sendJson<ProposalPrefillOut>('POST', '/proposals/prefill', {message_id: messageId, kind});


// ---- Alfred's page (shared/src/api/alfred.ts): his chats and check-ins ----

/** Chats, Archived, or a search's matches across both. */
export const chatsPath = ({archived = false, q = ''}: {archived?: boolean; q?: string} = {}) =>
  `/alfred/chats${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : archived ? '?archived=1' : ''}`;
export const CHECK_INS_PATH = '/alfred/check-ins';
/** The chats open as tabs in Alfred's window, the same on every device. */
export const TABS_PATH = '/alfred/tabs';
export const openTab = (conversationId: number) => sendJson<void>('POST', TABS_PATH, {conversation_id: conversationId});
export const closeTab = (conversationId: number) => sendJson<void>('DELETE', `${TABS_PATH}/${conversationId}`);
export const conversationPath = (id: number) => `/alfred/conversations/${id}`;
/** Something Alfred did himself, as its line shows it: refreshed as its command settles. */
export const actionPath = (id: number) => `/alfred/actions/${id}`;
export const undoAlfredAction = (id: number) => sendJson<AnswerActionOut>('POST', `/alfred/actions/${id}/undo`);
/** A draft Alfred wrote, as his answer's card shows it now: refreshed whenever a draft changes (logic/live.ts). */
export const answerDraftPath = (turnId: number, index: number) => `/alfred/turns/${turnId}/drafts/${index}`;
/** A check-in Alfred set up, as his answer's card shows it now: refreshed on the `alfred` live event (logic/live.ts). */
export const answerCheckInPath = (turnId: number, index: number) => `/alfred/turns/${turnId}/check-ins/${index}`;
/** Discard's Undo started the draft again under a new id: the card follows it. */
export async function draftRestored(turnId: number, index: number, draftId: number): Promise<AnswerDraftOut> {
  const draft = await sendJson<AnswerDraftOut>('POST', `${answerDraftPath(turnId, index)}/restored`, {draft_id: draftId} satisfies DraftRestoredInput);
  setCached(answerDraftPath(turnId, index), draft);
  return draft;
}
export const renameChat = (id: number, name: string) => sendJson<void>('PATCH', `/alfred/conversations/${id}`, {name});
export const archiveChat = (id: number, archived: boolean) => sendJson<void>('POST', `/alfred/conversations/${id}/${archived ? 'archive' : 'unarchive'}`);
export const readChat = (id: number) => sendJson<void>('POST', `/alfred/conversations/${id}/read`);
export const deleteChat = (id: number) => sendJson<void>('DELETE', `/alfred/conversations/${id}`);
export const setCheckIn = (input: CheckInSheetInput) => sendJson<CheckInOut>('POST', CHECK_INS_PATH, input);
export const changeCheckIn = (id: number, patch: CheckInPatchInput) => sendJson<CheckInOut>('PATCH', `/alfred/check-ins/${id}`, patch);
export const checkInDone = (id: number) => sendJson<void>('POST', `/alfred/check-ins/${id}/done`);
export const checkInAgain = (id: number, dueAt: string) => sendJson<CheckInOut>('POST', `/alfred/check-ins/${id}/again`, {due_at: dueAt});
/** Mark done: the check-in's one open task completed and the check-in closed, its command answered. The task's lists are read again after. */
export const checkInMarkDone = (id: number) => sendJson<CommandOut>('POST', `/alfred/check-ins/${id}/mark-done`).finally(() => void refreshItems());
/** Mark done's Undo, sent again once the completion before it reaches Todoist, as a tick's Undo is. */
export const checkInMarkDoneUndo = (id: number, itemId: number) =>
  afterPending(() => sendJson<CommandOut>('POST', `/alfred/check-ins/${id}/mark-done/undo`, {item_id: itemId} satisfies MarkDoneUndoInput)).finally(() => void refreshItems());
export const deleteCheckIn = (id: number) => sendJson<void>('DELETE', `/alfred/check-ins/${id}`);
