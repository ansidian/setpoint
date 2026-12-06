// Search's routes, Alfred's and the proposals from an email, and Places' suggestions. Mounted under
// /api behind the session (app.ts).
import {
  alfredActedInput, askPauseAnswerInput, chatPatchInput, markDoneUndoInput, draftRestoredInput, checkInAgainInput, checkInPatchInput, checkInSheetInput, tabInput, placeInput, placesInput, askInput, proposalInput, proposalReminderInput, searchChipRemovedInput, searchInput, searchOpenedInput, searchSuggestionInput, searchSuggestionLogInput,
} from '@setpoint/shared';
import type {AskEvent} from '@setpoint/shared';
import {eq} from 'drizzle-orm';
import {Hono} from 'hono';
import {streamSSE} from 'hono/streaming';
import type {Context} from 'hono';
import {z} from 'zod';
import {beginAsk, fixActed, mailActed, proposalActed, stopAlfred} from '../alfred/ask.ts';
import {presentAction, undoAction} from '../alfred/acting.ts';
import {answerDraft, draftRestored} from '../alfred/drafting.ts';
import {commandPresenter} from '../commands/index.ts';
import {answerCheckIn} from '../alfred/settingCheckIns.ts';
import {setProposalReminder} from '../alfred/proposalReminder.ts';
import {setCheckInFromSheet} from '../alfred/sheetCheckIn.ts';
import {archiveChat, askAgain, changeCheckIn, closeCheckIn, markCheckInDone, undoMarkDone, closeTab, conversation, deleteChat, deleteCheckIn, listChats, listCheckIns, listTabs, openTab, readChat, renameChat} from '../alfred/chats.ts';
import type {AlfredOptions} from '../alfred/ask.ts';
import {permissionsOut} from '../alfred/permissions.ts';
import {answerPause} from '../alfred/pauses.ts';
import {enabledRegistrations} from '../alfred/registered.ts';
import {prefillFromMessage} from '../alfred/prefill.ts';
import type {PrefillOptions} from '../alfred/prefill.ts';
import {inviteOf, proposeFromMessage} from '../alfred/proposals.ts';
import * as t from '../db/schema.ts';
import {invalid, parse, SetpointError} from '../errors.ts';
import {devPlace, devPlaces} from '../providers/dev/index.ts';
import {placeDetails, placeSuggestions} from '../providers/gcal/places.ts';
import {recordChipRemoved, recordOpened, recordSuggestion} from '../search/log.ts';
import {SearchReader} from '../search/reading.ts';
import type {SearchReaderOptions} from '../search/reading.ts';
import {ProviderError} from '../sync/errors.ts';
import {readSecret} from '../secrets/store.ts';
import {getSettings} from '../settings.ts';
import type {Store} from '../store.ts';
import type {SyncEngine} from '../sync/engine.ts';
import type {AppOptions} from './app.ts';

const id = (value: string) => parse(z.coerce.number().pipe(z.int().positive()), value);
const draftIndex = (value: string) => parse(z.coerce.number().pipe(z.int().min(0).max(20)), value);

async function body(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw invalid('The body must be JSON.');
  }
}

export interface SearchApiOptions {
  engine: SyncEngine | null;
  alfred: AlfredOptions;
  prefill: PrefillOptions;
  reading: Omit<SearchReaderOptions, 'store'>;
  providers: NonNullable<AppOptions['providers']>;
  production: boolean;
  // Setpoint's own origin for a request: an item Alfred creates from an email links to it.
  origin: (c: Context) => string;
}

export function searchApi(store: Store, {engine, alfred, prefill, reading, providers, production, origin}: SearchApiOptions) {
  const api = new Hono();
  const searchReader = new SearchReader({store, ...reading});
  const presentCommand = commandPresenter(store);

  // ---- Search, Alfred and proposals, and Places ----

  api.post('/search', async c => c.json(await searchReader.search(parse(searchInput, await body(c)))));
  api.post('/search/suggestion', async c => c.json(await searchReader.suggest(parse(searchSuggestionInput, await body(c)))));
  api.post('/search/suggestion-log', async c => {
    recordSuggestion(store, parse(searchSuggestionLogInput, await body(c)));
    return c.body(null, 204);
  });
  api.post('/search/opened', async c => {
    recordOpened(store, parse(searchOpenedInput, await body(c)));
    return c.body(null, 204);
  });
  api.post('/search/chip-removed', async c => {
    recordChipRemoved(store, parse(searchChipRemovedInput, await body(c)));
    return c.body(null, 204);
  });
  api.post('/proposals/from-message', async c => {
    const input = parse(proposalInput, await body(c));
    return c.json(proposeFromMessage(store, input.message_id, input.kind, {}, await inviteOf(store, engine, input.message_id)));
  });
  api.post('/proposals/prefill', async c => {
    const input = parse(proposalInput, await body(c));
    return c.json(await prefillFromMessage(store, engine, input.message_id, input.kind, prefill));
  });
  api.get('/alfred/conversations/:id', c => c.json(conversation(store, id(c.req.param('id')), alfred.registered)));
  // Alfred's page: his chats and check-ins (shared/src/api/alfred.ts).
  api.get('/alfred/chats', c => c.json(listChats(store, {archived: c.req.query('archived') === '1', q: c.req.query('q') ?? ''})));
  api.patch('/alfred/conversations/:id', async c => {
    renameChat(store, id(c.req.param('id')), parse(chatPatchInput, await body(c)).name);
    return c.body(null, 204);
  });
  api.post('/alfred/conversations/:id/archive', c => {
    archiveChat(store, id(c.req.param('id')), true);
    return c.body(null, 204);
  });
  api.post('/alfred/conversations/:id/unarchive', c => {
    archiveChat(store, id(c.req.param('id')), false);
    return c.body(null, 204);
  });
  api.post('/alfred/conversations/:id/read', c => {
    readChat(store, id(c.req.param('id')));
    return c.body(null, 204);
  });
  api.delete('/alfred/conversations/:id', c => {
    deleteChat(store, id(c.req.param('id')));
    return c.body(null, 204);
  });
  api.get('/alfred/tabs', c => c.json(listTabs(store)));
  api.post('/alfred/tabs', async c => {
    openTab(store, parse(tabInput, await body(c)).conversation_id);
    return c.body(null, 204);
  });
  api.delete('/alfred/tabs/:id', c => {
    closeTab(store, id(c.req.param('id')));
    return c.body(null, 204);
  });
  api.get('/alfred/check-ins', c => c.json(listCheckIns(store)));
  // Settings › Alfred › Permissions: its rows, a module's while it's on. Their states are settings.
  api.get('/alfred/permissions', c => c.json(permissionsOut(enabledRegistrations(store, alfred.registered))));
  api.post('/alfred/check-ins', async c => c.json(setCheckInFromSheet(store, parse(checkInSheetInput, await body(c))), 201));
  api.patch('/alfred/check-ins/:id', async c => c.json(changeCheckIn(store, id(c.req.param('id')), parse(checkInPatchInput, await body(c)))));
  api.post('/alfred/check-ins/:id/done', c => {
    closeCheckIn(store, id(c.req.param('id')), 'done');
    return c.body(null, 204);
  });
  api.post('/alfred/check-ins/:id/mark-done', c => c.json(presentCommand(markCheckInDone(store, id(c.req.param('id'))))));
  api.post('/alfred/check-ins/:id/mark-done/undo', async c => c.json(presentCommand(undoMarkDone(store, id(c.req.param('id')), parse(markDoneUndoInput, await body(c)).item_id))));
  api.post('/alfred/check-ins/:id/again', async c => c.json(askAgain(store, id(c.req.param('id')), parse(checkInAgainInput, await body(c)).due_at)));
  api.delete('/alfred/check-ins/:id', c => {
    deleteCheckIn(store, id(c.req.param('id')));
    return c.body(null, 204);
  });
  // The question answered as it's written: its trail and words, then the answer or the failure. A
  // question refused before anything is asked (no key, a thread ended) is refused as JSON. One whose
  // page goes away is still answered and kept; only Stop stops it.
  api.post('/alfred/ask', async c => {
    const ask = beginAsk(store, parse(askInput, await body(c)), {...alfred, engine, origin: origin(c)});
    return streamSSE(c, async stream => {
      const send = (event: AskEvent) => stream.writeSSE({data: JSON.stringify(event)}).catch(() => {});
      // While he waits at a pause nothing else is sent, so a comment every 20 seconds keeps the stream alive past proxies' idle limits.
      let beat: ReturnType<typeof setInterval> | null = null;
      const quiet = () => {
        if (beat) clearInterval(beat);
        beat = null;
      };
      try {
        const answer = await ask({
          step: step => void send({type: 'step', step}), words: text => void send({type: 'words', text}),
          paused: pause => {
            void send({type: 'paused', pause});
            quiet();
            beat = setInterval(() => void stream.write(': waiting\n\n').catch(() => {}), 20_000);
          },
          resumed: pauseId => {
            quiet();
            void send({type: 'resumed', pause_id: pauseId});
          },
        }).finally(quiet);
        await send({type: 'answer', answer});
      } catch (error) {
        const known = error instanceof SetpointError;
        if (!known) console.error('Alfred failed:', error);
        await send({type: 'error', status: known ? error.status : 500, error: {code: known ? error.code : 'internal', message: known ? error.message : 'Something went wrong; the server log has the details.'}});
      }
    });
  });
  api.post('/alfred/asks/:askId/stop', c => {
    stopAlfred(store, c.req.param('askId'));
    return c.body(null, 204);
  });
  // Allow or Deny for the pause a question waits at, by its id: the first answer wins, a later one refused.
  api.post('/alfred/asks/:askId/pause', async c => {
    const {pause_id, allow, ticked} = parse(askPauseAnswerInput, await body(c));
    answerPause(store, c.req.param('askId'), pause_id, allow, ticked);
    return c.body(null, 204);
  });
  api.post('/alfred/acted', async c => {
    const {turn_id, index, fix, mail, acted} = parse(alfredActedInput, await body(c));
    if (fix) fixActed(store, turn_id, index, acted);
    else if (mail) mailActed(store, turn_id, index, acted);
    else proposalActed(store, turn_id, index);
    return c.body(null, 204);
  });
  // Undo on something he did himself: a create deleted, a change changed back, a fix or a conversation put back.
  api.get('/alfred/actions/:id', c => c.json(presentAction(store, id(c.req.param('id')), alfred.registered)));
  api.post('/alfred/actions/:id/undo', c => c.json(undoAction(store, id(c.req.param('id')), alfred.registered)));
  // A new task's proposal set as a reminder instead, shown in its place as his check-ins are.
  api.post('/alfred/turns/:id/proposals/:index/reminder', async c => {
    const input = parse(proposalReminderInput, await body(c));
    return c.json(setProposalReminder(store, id(c.req.param('id')), draftIndex(c.req.param('index')), input));
  });
  // A draft Alfred wrote, as his answer's card shows it, and Discard's Undo starting it again.
  api.get('/alfred/turns/:id/drafts/:index', c => c.json(answerDraft(store, id(c.req.param('id')), draftIndex(c.req.param('index')))));
  // A check-in Alfred set up, as his answer's card shows it.
  api.get('/alfred/turns/:id/check-ins/:index', c => c.json(answerCheckIn(store, id(c.req.param('id')), draftIndex(c.req.param('index')))));
  api.post('/alfred/turns/:id/drafts/:index/restored', async c => {
    const {draft_id} = parse(draftRestoredInput, await body(c));
    return c.json(draftRestored(store, id(c.req.param('id')), draftIndex(c.req.param('index')), draft_id));
  });
  api.get('/places', async c => {
    const input = parse(placesInput, c.req.query());
    const key = readSecret(store, 'places_api_key');
    // The seed's dev runs suggest invented places instead (never Google's).
    if (!key && !production && store.db.select({id: t.sources.id}).from(t.sources).where(eq(t.sources.dev, true)).get()) return c.json(devPlaces(input.query));
    if (!key) throw new SetpointError('places_not_configured', 'Add a Google Maps key in Settings › Places for place suggestions.', 503);
    try {
      return c.json(await placeSuggestions(providers.places ?? {}, key, input.query, input.session_token, getSettings(store).calendar.home));
    } catch (error) {
      if (error instanceof ProviderError) throw new SetpointError('places_failed', error.message, 502);
      throw error;
    }
  });

  // One place with its coordinates, for Home in Settings › Places, and the dev runs'
  // invented places likewise.
  api.get('/places/:place_id', async c => {
    const input = parse(placeInput, c.req.query());
    const placeId = parse(z.string().min(1).max(300), c.req.param('place_id'));
    const key = readSecret(store, 'places_api_key');
    if (!key && !production && store.db.select({id: t.sources.id}).from(t.sources).where(eq(t.sources.dev, true)).get()) {
      const place = devPlace(placeId);
      if (!place) throw new SetpointError('not_found', 'No such place.', 404);
      return c.json(place);
    }
    if (!key) throw new SetpointError('places_not_configured', 'Add a Google Maps key in Settings › Places for place suggestions.', 503);
    try {
      return c.json(await placeDetails(providers.places ?? {}, key, placeId, input.session_token ?? null));
    } catch (error) {
      if (error instanceof ProviderError) throw new SetpointError('places_failed', error.message, 502);
      throw error;
    }
  });

  return api;
}
