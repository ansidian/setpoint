// A draft leaves Drafts when it's sent, as when it's deleted: the send worker says which, so a card
// in Alfred's answer showing a draft he wrote says Sent (alfred/drafting.ts).
import {eq, sql} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {noteLive} from '../store.ts';
import type {Store} from '../store.ts';

/**
 * The send worker's: a draft was sent, so a card showing one of Alfred's says Sent rather than
 * deleted. Inside the write that takes the draft from Drafts.
 */
export function markDraftSent(store: Store, draftId: number) {
  const turns = store.db.select({id: t.alfredTurns.id, conversationId: t.alfredTurns.conversationId, drafts: t.alfredTurns.drafts}).from(t.alfredTurns)
    .where(sql`exists (select 1 from json_each(${t.alfredTurns.drafts}) where json_extract(value, '$.draft_id') = ${draftId})`).all();
  for (const turn of turns) {
    store.db.update(t.alfredTurns).set({drafts: turn.drafts.map(one => (one.draft_id === draftId ? {...one, sent: true} : one))}).where(eq(t.alfredTurns.id, turn.id)).run();
  }
  if (turns.length) noteLive(store, {type: 'alfred', conversations: [...new Set(turns.map(turn => turn.conversationId))], check_ins: []});
}
