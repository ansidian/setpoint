// The sample's Alfred: a few chats over the sample's mail, kept as he would have kept them, and a
// check-in in each of Check-ins' groups: one Ready to read (run this morning), three Upcoming (the
// last a reminder, which rests on nothing), and two Earlier (closed quietly, and Done). Two chats are archived. Everything is invented, timed around
// the seed's clock (Wed Oct 7, 9:12 AM), and inside Settings › Alfred's 30 days, so the first pass
// archives nothing and runs nothing.
import {eq} from 'drizzle-orm';
import {CLAUDE_MODELS} from '@setpoint/shared';
import type {AnswerOut} from '@setpoint/shared';
import * as t from '../db/schema.ts';
import type {OpenDatabase} from '../db/open.ts';

type Db = OpenDatabase['db'];
type At = [string, string];
type Turn = {at: At; q: string; a: string | null; sources?: string[]; bold?: string[]};
type Chat = {key: string; name: string; turns: Turn[]; archived?: At};

const CHATS: Chat[] = [
  {key: 'coffee', name: 'Contoso Coffee order', turns: [
    {at: ['2026-09-22', '08:40'], q: 'Did Contoso Coffee answer about the damaged order?', a: 'Not yet. You wrote them Sep 21 at 8:30 AM that order 4417 arrived damaged.', sources: ['Order 4417 arrived damaged'], bold: ['Not yet.']},
    {at: ['2026-10-05', '10:02'], q: 'Check Wednesday morning whether they’ve replied about the refund', a: 'I’ll check Wednesday at 9:00 AM whether Contoso Coffee has replied about order 4417.'},
  ]},
  {key: 'coffee-run', name: 'Check-in · Contoso Coffee’s reply', turns: [
    {at: ['2026-10-07', '09:00'], q: 'Has Contoso Coffee replied about the damaged order 4417?', a: 'Contoso Coffee hasn’t replied. Nothing from them since your email Sep 21 at 8:30 AM, apart from their October newsletter.',
      sources: ['Order 4417 arrived damaged'], bold: ['Contoso Coffee hasn’t replied.']},
  ]},
  {key: 'lease', name: 'Lease renewal', turns: [
    {at: ['2026-10-06', '14:18'], q: 'When do I need to sign the lease renewal?', a: 'By Oct 31, 2026, per Parkside’s Sep 30 email.', sources: ['Lease renewal terms'], bold: ['Oct 31, 2026']},
    {at: ['2026-10-06', '14:20'], q: 'Check Monday that Parkside has my signed renewal', a: 'I’ll check Monday at 9:00 AM whether Parkside has confirmed your signed renewal.'},
  ]},
  {key: 'trey', name: 'Data Engineer I interview', turns: [
    {at: ['2026-10-05', '18:30'], q: 'When is the Trey Research interview?', a: 'Tue, Oct 20 at 2:00 PM, a video call, per Trey Research’s email.', sources: ['Interview confirmed: Data Engineer I'], bold: ['Tue, Oct 20 at 2:00 PM']},
    {at: ['2026-10-05', '18:31'], q: 'The day before, check if they’ve sent the call link', a: 'I’ll check Monday, Oct 19 at 9:00 AM whether Trey Research has sent the call link.'},
  ]},
  {key: 'exams', name: 'CS 101 final', turns: [
    {at: ['2026-10-04', '20:05'], q: 'When is my CS 101 final?', a: 'Thu, Dec 10 at 8:00 AM, per the final exam schedule.', sources: ['Final exam schedule · CS 101'], bold: ['Thu, Dec 10 at 8:00 AM']},
  ]},
  {key: 'dinner', name: 'Dinner with Sam', turns: [
    {at: ['2026-10-06', '12:10'], q: 'Where did Sam want to have dinner Friday?', a: 'Blue Door at 7, per Sam’s email.', sources: ['Dinner Friday?'], bold: ['Blue Door at 7']},
    {at: ['2026-10-06', '12:11'], q: 'Check tonight whether Sam booked it', a: 'I’ll check tonight at 6:00 PM whether Sam has booked the table.'},
  ]},
  {key: 'dinner-run', name: 'Check-in · Sam’s booking', turns: [
    {at: ['2026-10-06', '18:00'], q: 'Has Sam booked the table at Blue Door for Friday?', a: 'Nothing new from Sam since his email this morning, which already offers to book Blue Door at 7.', sources: ['Dinner Friday?']},
  ]},
  {key: 'bill', name: 'Proseware bill', turns: [
    {at: ['2026-10-01', '09:30'], q: 'Remind me Saturday to look at the Proseware bill', a: 'I’ll check Saturday at 9:00 AM whether the Proseware bill has come.'},
  ]},
  {key: 'bill-run', name: 'Check-in · Proseware bill', turns: [
    {at: ['2026-10-03', '09:00'], q: 'Has the Proseware bill come?', a: 'Your Proseware bill of $89.99 is ready. Autopay pays it on Oct 21.', sources: ['Bill is ready'], bold: ['$89.99']},
  ]},
  {key: 'dentist', name: 'Dentist reminder', turns: [
    {at: ['2026-10-06', '20:40'], q: 'Just remind me on the 22nd at 4 to call the dentist about moving my cleaning, no task', a: 'I’ll remind you Thu, Oct 22 at 4:00 PM to call the dentist about moving your cleaning.'},
  ]},
  {key: 'warranty', name: 'Tailspin warranty', archived: ['2026-09-29', '09:00'], turns: [
    {at: ['2026-08-30', '13:40'], q: 'Did I send the warranty claim to Tailspin?', a: 'Yes, Aug 30 at 1:22 PM, from iCloud.', sources: ['Warranty claim'], bold: ['Aug 30 at 1:22 PM']},
  ]},
  {key: 'renters', name: 'Renters policy', archived: ['2026-10-01', '09:00'], turns: [
    {at: ['2026-08-31', '17:02'], q: 'When does my renters policy renew?', a: 'Automatically on Sep 15, with nothing to do.', sources: ['Your renters policy renewal is coming up'], bold: ['Sep 15']},
  ]},
];

type CheckIn = {
  source: string; run?: string; title: string; what: string; asked: string; askedAt: At; note: string; sources: string[]; due: At;
  status: 'upcoming' | 'ready' | 'closed'; closedAs?: 'done' | 'quiet'; closedAt?: At; finding?: string; reminder?: boolean;
};

const CHECK_INS: CheckIn[] = [
  {source: 'coffee', run: 'coffee-run', title: 'Contoso Coffee’s reply', what: 'Has Contoso Coffee replied about the damaged order 4417?',
    asked: 'Check Wednesday morning whether they’ve replied about the refund', askedAt: ['2026-10-05', '10:02'],
    note: 'Order 4417 arrived damaged; the user wrote Contoso Coffee’s help desk Sep 21 asking for a refund and hasn’t heard back.',
    sources: ['Order 4417 arrived damaged'], due: ['2026-10-07', '09:00'], status: 'ready', finding: 'Contoso Coffee hasn’t replied.'},
  {source: 'lease', title: 'Parkside’s confirmation', what: 'Has Parkside confirmed they have the signed lease renewal?',
    asked: 'Check Monday that Parkside has my signed renewal', askedAt: ['2026-10-06', '14:20'],
    note: 'The renewal must be signed by Oct 31. The user is signing it this week and wants to know Parkside received it.',
    sources: ['Lease renewal terms'], due: ['2026-10-12', '09:00'], status: 'upcoming'},
  {source: 'trey', title: 'Trey’s call link', what: 'Has Trey Research sent the video call link for the Oct 20 interview?',
    asked: 'The day before, check if they’ve sent the call link', askedAt: ['2026-10-05', '18:31'],
    note: 'Data Engineer I interview, Tue Oct 20 at 2:00 PM by video. Their confirmation said a link would follow.',
    sources: ['Interview confirmed: Data Engineer I'], due: ['2026-10-19', '09:00'], status: 'upcoming'},
  {source: 'dentist', title: 'Call the dentist', what: 'Call the dentist about moving your cleaning',
    asked: 'Just remind me on the 22nd at 4 to call the dentist about moving my cleaning, no task', askedAt: ['2026-10-06', '20:40'], note: '',
    sources: [], due: ['2026-10-22', '16:00'], status: 'upcoming', reminder: true},
  {source: 'dinner', run: 'dinner-run', title: 'Sam’s booking', what: 'Has Sam booked the table at Blue Door for Friday?',
    asked: 'Check tonight whether Sam booked it', askedAt: ['2026-10-06', '12:11'], note: 'Dinner Friday at Blue Door at 7; Sam offered to book.',
    sources: ['Dinner Friday?'], due: ['2026-10-06', '18:00'], status: 'closed', closedAs: 'quiet', closedAt: ['2026-10-06', '18:00'],
    finding: 'Nothing new from Sam since his email this morning.'},
  {source: 'bill', run: 'bill-run', title: 'Proseware bill', what: 'Has the Proseware bill come?',
    asked: 'Remind me Saturday to look at the Proseware bill', askedAt: ['2026-10-01', '09:30'], note: 'The monthly internet bill, paid by autopay.',
    sources: [], due: ['2026-10-03', '09:00'], status: 'closed', closedAs: 'done', closedAt: ['2026-10-03', '11:45'], finding: 'Your Proseware bill of $89.99 is ready.'},
];

/** The sample's chats and check-ins. `iso` turns the seed's wall-clock times into instants. */
export function seedAlfred(db: Db, iso: (at: At) => string) {
  const idOf = (subject: string) => {
    const row = db.select({id: t.messages.id}).from(t.messages).where(eq(t.messages.subject, subject)).get();
    if (!row) throw new Error(`The sample has no email "${subject}".`);
    return row.id;
  };
  const chats = new Map<string, number>();
  for (const chat of CHATS) {
    const items: unknown[] = [];
    let last: string | null = null;
    chat.turns.forEach((turn, index) => {
      const toolId = `toolu_seed_${chat.key}_${index}`;
      items.push(last
        ? {role: 'user', content: [{type: 'tool_result', tool_use_id: last, content: JSON.stringify({shown: true})}, {type: 'text', text: turn.q}]}
        : {role: 'user', content: turn.q});
      items.push({role: 'assistant', content: [{type: 'tool_use', id: toolId, name: 'answer', input: {found: turn.a !== null, text: turn.a ?? '', source_ids: (turn.sources ?? []).map(idOf), emphasis: turn.bold ?? []}}]});
      last = toolId;
    });
    const seen = [...new Set(chat.turns.flatMap(turn => (turn.sources ?? []).map(idOf)))];
    const touched = iso(chat.turns.at(-1)!.at);
    const id = db.insert(t.alfredConversations).values({
      messageId: null, provider: 'anthropic', model: CLAUDE_MODELS.opus.id, name: chat.name, createdAt: iso(chat.turns[0]!.at), touchedAt: touched,
      archivedAt: chat.archived ? iso(chat.archived) : null,
      transcript: {items, pending: last ? [{id: last, output: JSON.stringify({shown: true})}] : [], seen},
    }).returning({id: t.alfredConversations.id}).get().id;
    chats.set(chat.key, id);
    for (const turn of chat.turns) {
      const emphasis: AnswerOut['emphasis'] = (turn.bold ?? []).flatMap(phrase => {
        const start = turn.a?.indexOf(phrase) ?? -1;
        return start >= 0 ? [{start, end: start + phrase.length}] : [];
      });
      db.insert(t.alfredTurns).values({
        conversationId: id, at: iso(turn.at), question: turn.q, answer: turn.a, emphasis, sourceIds: (turn.sources ?? []).map(idOf),
        searched: [], proposals: [], trail: (turn.sources ?? []).length ? [{tool: 'search_mail', query: turn.q.split(' ').slice(-2).join(' ').replace(/[?.]$/, '')}] : [],
      }).run();
    }
  }
  for (const one of CHECK_INS) {
    db.insert(t.alfredCheckIns).values({
      conversationId: chats.get(one.source)!, runConversationId: one.run ? chats.get(one.run)! : null, title: one.title, what: one.what,
      asked: one.asked, askedAt: iso(one.askedAt), note: one.note, sourceIds: one.sources.map(idOf), dueAt: iso(one.due), status: one.status,
      closedAs: one.closedAs ?? null, ranAt: one.run ? iso(one.due) : null, closedAt: one.closedAt ? iso(one.closedAt) : null,
      finding: one.finding ?? null, setFrom: one.reminder ? 'reminder' : null, createdAt: iso(one.askedAt),
    }).run();
  }
}
