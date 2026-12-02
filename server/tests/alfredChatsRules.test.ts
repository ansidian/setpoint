// Alfred's page's pure rules (domain/alfredChats.ts), as tables: when an untouched chat archives,
// what a chat is called before and after Alfred names it, how Check-ins groups and orders its rows,
// what a check-in's run starts from, and what a chat search matches.
import {describe, expect, test} from 'vitest';
import {archiveCutoff, chatMatch, chatName, checkInGroup, firstSentence, givenName, groupCheckIns, runChatName, runOpening, searchWords} from '../src/domain/alfredChats.ts';

const NOW = '2026-10-07T16:12:00.000Z';

describe('Archive chats after', () => {
  test.each([
    ['1 day', 1, '2026-10-06T16:12:00.000Z'],
    ['7 days', 7, '2026-09-30T16:12:00.000Z'],
    ['30 days', 30, '2026-09-07T16:12:00.000Z'],
    ['Never', null, null],
  ])('%s: chats untouched before this are archived', (_, days, cutoff) => {
    expect(archiveCutoff(days, NOW)).toBe(cutoff);
  });
});

describe('a chat\'s name', () => {
  test.each([
    ['Alfred\'s or the user\'s', 'Jordan · parking', 'Has Jordan replied?', 'Jordan · parking'],
    ['a blank one: the first question', '  ', 'Has Jordan replied?', 'Has Jordan replied?'],
    ['none yet: the first question', null, 'When is my lease renewal due?', 'When is my lease renewal due?'],
    ['a long first question, cut at a word', null, 'Can you find every email from Northwind about the onboarding paperwork and the parking agreement?', 'Can you find every email from Northwind about…'],
    ['its spaces closed up', null, 'When   is\nthe dentist?', 'When is the dentist?'],
    ['nothing asked yet', null, null, 'New chat'],
  ])('%s', (_, name, first, shown) => {
    expect(chatName(name, first)).toBe(shown);
  });

  test.each([
    ['as given', 'Lease renewal', 'Lease renewal'],
    ['its quotes and full stop dropped', '“Jordan’s reply.”', 'Jordan’s reply'],
    ['on one line', 'Lease\nrenewal', 'Lease renewal'],
    ['cut to 80', 'x'.repeat(90), 'x'.repeat(80)],
    ['empty: none', '  ', null],
    ['not text: none', 42, null],
    ['left out: none', undefined, null],
  ])('the name Alfred gives: %s', (_, given, kept) => {
    expect(givenName(given)).toBe(kept);
  });

  test('a run chat is named after its check-in', () => {
    expect(runChatName('Jordan’s reply')).toBe('Check-in · Jordan’s reply');
  });

  test.each([
    ['its first sentence', 'Jordan hasn’t replied. Nothing since Mon.', 'Jordan hasn’t replied.'],
    ['a question', 'Did it post? Not yet.', 'Did it post?'],
    ['one sentence with no stop', 'Nothing new', 'Nothing new'],
    ['a decimal point is no stop', 'It’s $89.99 now. Paid Oct 21.', 'It’s $89.99 now.'],
  ])('a run\'s finding: %s', (_, text, finding) => {
    expect(firstSentence(text)).toBe(finding);
  });
});

describe('Check-ins\' groups', () => {
  const row = (id: number, status: 'upcoming' | 'ready' | 'closed', at: {dueAt?: string; ranAt?: string; closedAt?: string} = {}) => ({
    id, status, dueAt: at.dueAt ?? '2026-10-10T16:00:00.000Z', ranAt: at.ranAt ?? null, closedAt: at.closedAt ?? null,
  });

  test.each([
    ['upcoming', 'upcoming'],
    ['ready', 'ready'],
    ['closed', 'earlier'],
  ] as const)('a %s check-in is in %s', (status, group) => {
    expect(checkInGroup({status})).toBe(group);
  });

  test('Ready to read newest run first, Upcoming soonest first, Earlier most recently closed first, ties the newer first', () => {
    const groups = groupCheckIns([
      row(1, 'upcoming', {dueAt: '2026-10-19T16:00:00.000Z'}),
      row(2, 'upcoming', {dueAt: '2026-10-12T16:00:00.000Z'}),
      row(3, 'ready', {ranAt: '2026-10-06T16:00:00.000Z'}),
      row(4, 'ready', {ranAt: '2026-10-07T16:00:00.000Z'}),
      row(5, 'closed', {ranAt: '2026-10-03T16:00:00.000Z', closedAt: '2026-10-03T18:45:00.000Z'}),
      row(6, 'closed', {ranAt: '2026-10-07T01:00:00.000Z', closedAt: '2026-10-07T01:00:00.000Z'}),
      row(7, 'upcoming', {dueAt: '2026-10-12T16:00:00.000Z'}),
    ]);
    expect({ready: groups.ready.map(one => one.id), upcoming: groups.upcoming.map(one => one.id), earlier: groups.earlier.map(one => one.id)})
      .toEqual({ready: [4, 3], upcoming: [7, 2, 1], earlier: [6, 5]});
  });
});

describe('a check-in\'s run starts from its saved context alone', () => {
  const context = {
    what: 'Has Jordan replied to the parking email?', asked: 'Remind me if he hasn’t replied by Friday.', askedWhen: 'Mon 2026-10-05 11:20',
    note: 'Jordan Lee is the Northwind onboarding contact.', emails: ['message_id 12: You, "Re: parking", Mon 2026-10-05 11:14'], items: [],
  };

  test.each([
    ['the user\'s words and when', 'The user asked, Mon 2026-10-05 11:20: "Remind me if he hasn’t replied by Friday."'],
    ['what he said he would check', 'What you said you would check: Has Jordan replied to the parking email?'],
    ['his note', 'Your note on what matters: Jordan Lee is the Northwind onboarding contact.'],
    ['its emails, to read', 'The emails it rests on (read them with get_email):\n- message_id 12: You, "Re: parking", Mon 2026-10-05 11:14'],
  ])('it says %s', (_, line) => {
    expect(runOpening(context)).toContain(line);
  });

  test.each([
    ['no emails: says so', {emails: []}, 'It rests on no email.', 'The events and tasks'],
    ['items: lists them', {items: ['event "Northwind first day" on 2026-10-12 (key 4)']}, 'The events and tasks it rests on:\n- event "Northwind first day" on 2026-10-12 (key 4)', 'It rests on no email.'],
    ['no items: no line for them', {}, 'The emails it rests on', 'The events and tasks'],
    ['only if not done: says it runs because a named task is open, and how each stands', {condition: ['task "Car Wash" (key 12) is open', 'task "Water the plants" (key 13) was deleted']},
      'They asked for it only if this isn\'t done, and it isn\'t, so it runs:\n- task "Car Wash" (key 12) is open\n- task "Water the plants" (key 13) was deleted\nA task that was deleted is gone: say so.', 'You have checked this before'],
    ['no condition: no line for it', {condition: []}, 'The emails it rests on', 'only if this isn'],
  ])('%s', (_, change, has, hasnt) => {
    const opening = runOpening({...context, ...change});
    expect(opening).toContain(has);
    expect(opening).not.toContain(hasnt);
  });
});

describe('a check-in asked again is told what was said in its chat before', () => {
  const context = {
    what: 'Has Jordan replied to the parking email?', asked: 'Remind me if he hasn’t replied by Friday.', askedWhen: 'Mon 2026-10-05 11:20',
    note: 'Jordan Lee is the Northwind onboarding contact.', emails: [], items: [],
  };
  const earlier = [
    {at: 'Fri 2026-10-09 09:00', run: true, question: 'Has Jordan replied to the parking email?', answer: 'Jordan hasn’t replied.'},
    {at: 'Fri 2026-10-09 09:30', run: false, question: 'Did he read it?', answer: 'I can’t tell whether he read it.'},
    {at: 'Fri 2026-10-09 09:40', run: false, question: 'Stopped one', answer: null},
  ];

  test.each([
    ['the saved context still leads', 'What you said you would check: Has Jordan replied to the parking email?'],
    ['an earlier run by what it found', '- Fri 2026-10-09 09:00, your check found: "Jordan hasn’t replied."'],
    ['a follow-up by its question and answer', '- Fri 2026-10-09 09:30, the user asked: "Did he read it?" You answered: "I can’t tell whether he read it."'],
    ['a follow-up with no answer by its question', '- Fri 2026-10-09 09:40, the user asked: "Stopped one"'],
    ['to check afresh', 'The user asked you to check again now'],
  ])('it says %s', (_, line) => {
    expect(runOpening({...context, earlier})).toContain(line);
  });

  test('a first run says nothing of before', () => {
    expect(runOpening(context)).not.toContain('check again');
    expect(runOpening({...context, earlier: []})).not.toContain('check again');
  });
});

describe('chat search', () => {
  test.each([
    ['words, lower-cased', 'Lease Renewal', ['lease', 'renewal']],
    ['quotes and spaces dropped', '  "parking"  lot ', ['parking', 'lot']],
    ['nothing', '   ', []],
  ])('its words: %s', (_, query, words) => {
    expect(searchWords(query)).toEqual(words);
  });

  test.each([
    ['every word somewhere in the chat', ['Has Jordan replied?', 'Not yet, nothing about parking.'], ['jordan', 'parking'], {text: 'Has Jordan replied?', start: 4, end: 10}],
    ['a word missing: no match', ['Has Jordan replied?'], ['jordan', 'lease'], null],
    ['no words: no match', ['Anything'], [], null],
    ['the first text holding the first word', ['Lunch?', 'Blue Door at noon.'], ['door'], {text: 'Blue Door at noon.', start: 5, end: 9}],
    ['a long text: the run around it, led by …', ['One two three four five six seven eight nine ten eleven twelve thirteen parking at the north lot.'], ['parking'],
      {text: '…eight nine ten eleven twelve thirteen parking at the north lot.', start: 39, end: 46}],
  ])('%s', (_, texts, words, match) => {
    expect(chatMatch(texts, words)).toEqual(match);
  });
});
