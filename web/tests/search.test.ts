// Search, the Answer card and the proposal card's rules as tables: highlighted runs, reasons, the
// results line, what Alfred is asked, what the reader highlights, and how a proposal's time reads.
// For calendar results: Upcoming then Past, the row's day, and its line with a series' rule.
import type {AnswerOut, CalendarHiddenIn, CalendarOut, ItemOut, MatchReasonOut, ProposalOut, SearchChip, SearchResultOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {
  operatorAt, operatorMarks, operatorValues, withOperatorPick,
  FOLD_OPENS_UNDER, answerItemWhen, firstSection, nextAsk, foldFor, foldStartsOpen, leftOutSection, mentionsLine, resultSections, standsForWords, wordsBack, sameSuggestion, asksForSuggestion, suggestionKey, toggledFold, alfredQuestion, typedAfter, withStep, calendarResultGroups, calendarResultLine, hiddenLine, hiddenTip, failedLine, offersReminder, prefillMissLine, proposalHome, reminderPassed, proposalSummary, replacedTurns, shownProposals, finishedWords, resultDay, phraseRuns, namesProject, projectChoice, projectMatches, projectMenu, rankMatches, queryParts, readerMarks, reasonParts, resultSender, resultsLine, searchedLine, segments, showsQuestion, shownChoices, shownCalendarReasons, shownReasons, shownSources,
} from '../src/logic/search.ts';
import type {Run} from '../src/logic/search.ts';

const zone = SEED_TIME_ZONE;
const marked = (text: string, runs: Run[]) => segments(text, runs).map(part => (part.mark ? `[${part.text}]` : part.text)).join('');

describe('segments', () => {
  test.each<[string, string, Run[], string]>([
    ['no runs: the text as it is', 'Lease renewal terms', [], 'Lease renewal terms'],
    ['one run', 'Northwind Talent', [{start: 0, end: 9}], '[Northwind] Talent'],
    ['runs a space apart become one mark, as the boards draw them', 'Lease renewal terms', [{start: 0, end: 5}, {start: 6, end: 13}], '[Lease renewal] terms'],
    ['runs apart by a word stay apart', 'lease the renewal', [{start: 0, end: 5}, {start: 10, end: 17}], '[lease] the [renewal]'],
    ['overlapping and out of order', 'abcdefgh', [{start: 4, end: 7}, {start: 1, end: 5}], 'a[bcdefg]h'],
    ['empty runs are left out', 'abc', [{start: 1, end: 1}], 'abc'],
    ['an empty text', '', [], ''],
  ])('%s', (_name, text, runs, expected) => {
    expect(marked(text, runs)).toBe(expected);
  });
});

describe('phraseRuns: where a phrase starts a word, ignoring case', () => {
  test.each<[string, string, string[], string]>([
    ['every place', 'Thank you for applying to Northwind, and to northwind again.', ['Northwind'], 'Thank you for applying to [Northwind], and to [northwind] again.'],
    ['not inside a word', 'Northwinds and Southnorthwind', ['northwind'], '[Northwind]s and Southnorthwind'],
    ['money and dates with their punctuation', 'New monthly rent: $2,140 (currently $2,060)', ['$2,140'], 'New monthly rent: [$2,140] (currently $2,060)'],
    ['a phrase', 'Sign by: Oct 31, 2026', ['Oct 31, 2026'], 'Sign by: [Oct 31, 2026]'],
    ['regex characters are plain', 'a (b) c', ['(b)'], 'a [(b)] c'],
    ['blank phrases are skipped', 'abc', ['', ' '], 'abc'],
  ])('%s', (_name, text, phrases, expected) => {
    expect(marked(text, phraseRuns(text, phrases))).toBe(expected);
  });
});

const result = (fields: Partial<SearchResultOut>): SearchResultOut => ({
  id: 1, account_id: 1, subject: 'Update on your application', organisation: 'Northwind Talent', from_name: 'Northwind Recruiting', reasons: [], excerpt: '', highlights: [],
  ...fields,
} as SearchResultOut);

describe('resultSender: the organisation, else the name, with that field\'s highlights', () => {
  test('the organisation', () => {
    const row = result({highlights: [{field: 'from_name', start: 0, end: 9}, {field: 'organisation', start: 0, end: 9}]});
    expect(segments('Northwind Talent', [{start: 0, end: 9}])).toEqual(resultSender(row));
  });
  test('no organisation: the name', () => {
    expect(resultSender(result({organisation: null, from_name: 'Sam Lee', highlights: [{field: 'from_name', start: 4, end: 7}]}))).toEqual([{text: 'Sam ', mark: false}, {text: 'Lee', mark: true}]);
  });
});

// A reason shows only when the row doesn't already show it.
describe('shownReasons: what a result\'s why line keeps', () => {
  const org: MatchReasonOut = {field: 'organisation', label: 'Org Northwind', matched: ['Northwind']};
  const type: MatchReasonOut = {field: 'type', label: 'Type Rejection', matched: []};
  const date: MatchReasonOut = {field: 'date', label: 'Date Mar 14', matched: []};
  const sender: MatchReasonOut = {field: 'sender', label: 'Sender north', matched: ['north']};
  const subject: MatchReasonOut = {field: 'subject', label: 'Subject lease renewal', matched: ['lease', 'renewal']};
  const body: MatchReasonOut = {field: 'body', label: 'Body signed', matched: ['signed']};
  const account: MatchReasonOut = {field: 'account', label: 'Account Jobs', matched: []};
  test.each<[string, Partial<SearchResultOut>, string[]]>([
    ['chips: the highlighted organisation and the row\'s own day go, the type stays', {reasons: [org, type, date], highlights: [{field: 'organisation', start: 0, end: 9}]}, ['Type Rejection']],
    ['an organisation chip with nothing highlighted stays', {reasons: [org, type], highlights: []}, ['Org Northwind', 'Type Rejection']],
    ['free text in the highlighted sender goes', {reasons: [sender], highlights: [{field: 'organisation', start: 0, end: 5}]}, []],
    ['the sender is the name when there\'s no organisation', {organisation: null, reasons: [sender], highlights: [{field: 'organisation', start: 0, end: 5}]}, ['Sender north']],
    ['a highlighted subject and excerpt: both go', {reasons: [subject, body], highlights: [{field: 'subject', start: 0, end: 5}, {field: 'excerpt', start: 3, end: 9}]}, []],
    ['a body match the excerpt doesn\'t show stays', {reasons: [subject, body], highlights: [{field: 'subject', start: 0, end: 5}]}, ['Body signed']],
    ['an account chip stays', {reasons: [account], highlights: []}, ['Account Jobs']],
  ])('%s', (_name, fields, expected) => {
    expect(shownReasons(result(fields)).map(reason => reason.label)).toEqual(expected);
  });

  test.each<[string, {field: string; key: string; value: string}[], number, string[]]>([
    ['a highlighted title and the row\'s own day go; its calendar stays', [{field: 'title', key: 'Title', value: 'Dentist'}, {field: 'calendar', key: 'Calendar', value: 'Classes'}, {field: 'date', key: 'Date', value: 'Oct 8'}], 1, ['Calendar']],
    ['a place, which its line doesn\'t highlight, stays', [{field: 'place', key: 'Place', value: 'Blue Door'}], 0, ['Place']],
    ['a title match nothing highlights stays', [{field: 'title', key: 'Title', value: 'Dinner'}], 0, ['Title']],
  ])('calendar: %s', (_name, reasons, highlights, expected) => {
    const shown = shownCalendarReasons({reasons: reasons.map(reason => ({...reason, runs: []})), highlights: Array.from({length: highlights}, () => ({start: 0, end: 3}))} as never);
    expect(shown.map(reason => reason.key)).toEqual(expected);
  });
});

describe('reasonParts: the kind, then what matched', () => {
  test.each([
    ['Org Northwind', {key: 'Org', value: 'Northwind'}],
    ['Date Mar 14', {key: 'Date', value: 'Mar 14'}],
    ['Subject lease renewal', {key: 'Subject', value: 'lease renewal'}],
    ['Pinned', {key: 'Pinned', value: ''}],
  ])('%s', (label, parts) => {
    expect(reasonParts(label)).toEqual(parts);
  });
});

describe('the results line and the indexing line', () => {
  test.each<[number, 'newest' | 'match', string[]]>([
    [2, 'newest', ['2 results', 'newest first']],
    [1, 'newest', ['1 result', 'newest first']],
    [4, 'match', ['4 results']],
  ])('%i, %s', (total, order, parts) => {
    expect(resultsLine({total, order})).toEqual(parts);
  });
  test('no email has every word: says so, and how many have some', () => {
    expect(resultsLine({total: 1, order: 'match', partial: true})).toEqual(['No email has every word', '1 has some of them']);
    expect(resultsLine({total: 3, order: 'newest', partial: true})).toEqual(['No email has every word', '3 have some of them', 'newest first']);
  });
  test('the results above the fold, with none about the search being a plain list', () => {
    expect(firstSection({total: 18, first_section: 6})).toBe(6);
    expect(firstSection({total: 18, first_section: 18})).toBe(18);
    expect(firstSection({total: 18, first_section: 0})).toBe(18);
  });
});

describe('calendar search\'s hidden line: its words and, on the computer, its tip', () => {
  test.each<[number, CalendarHiddenIn | null, string, string | null]>([
    [1, 'calendars', '1 hidden', 'In hidden calendars'],
    [3, 'projects', '3 hidden', 'In hidden projects'],
    [12, 'both', '12 hidden', 'In hidden calendars and projects'],
    [0, null, '0 hidden', null],
  ])('%i in %s', (count, where, line, tip) => {
    expect(hiddenLine(count)).toBe(line);
    expect(hiddenTip(where)).toBe(tip);
  });
});

describe('the results by section, and the fold', () => {
  const rows = [1, 2, 3, 4, 5].map(id => ({id}));
  const none = new Set<number>();

  test.each<[string, number, number, boolean, ReadonlySet<number>, number[], number, number[]]>([
    ['folded, the rows under it held back', 5, 2, false, none, [1, 2], 3, []],
    ['opened, they follow in the server\'s order', 5, 2, true, none, [1, 2], 3, [3, 4, 5]],
    ['opened with a page still to come, it counts them', 12, 2, true, none, [1, 2], 10, [3, 4, 5]],
    ['more above it than have come: no fold yet', 12, 8, true, none, [1, 2, 3, 4, 5], 0, []],
    ['nothing under it', 5, 5, false, none, [1, 2, 3, 4, 5], 0, []],
    ['nothing about the search: a plain list, no fold', 5, 0, false, none, [1, 2, 3, 4, 5], 0, []],
    ['Trash takes a row above it without moving a row up', 5, 2, false, new Set([1]), [2], 3, []],
    ['Trash takes one under it from the count', 5, 2, true, new Set([4]), [1, 2], 2, [3, 5]],
  ])('%s', (_, total, first_section, open, gone, about, more, mentions) => {
    const sections = resultSections(rows, {total, first_section}, open, gone);
    expect(sections.about.map(row => row.id)).toEqual(about);
    expect(sections.more).toBe(more);
    expect(sections.mentions.map(row => row.id)).toEqual(mentions);
  });

  test('no answer yet shows what\'s there', () => {
    expect(resultSections(rows, null, false, none)).toEqual({about: rows, more: 0, mentions: []});
  });

  test.each<[number, boolean]>([
    [0, false], [1, true], [FOLD_OPENS_UNDER - 1, true], [FOLD_OPENS_UNDER, false],
  ])('a first section of %i: starts open, %s', (first_section, open) => {
    expect(foldStartsOpen({first_section})).toBe(open);
    expect(foldFor(null, {chips: [], text: 'water bill', first_section})?.open).toBe(open);
  });

  describe('a search\'s fold', () => {
    const answer = (text: string, first_section: number, chips: SearchChip[] = []) => ({text, first_section, chips});
    const thin = foldFor(null, answer('fhw', 1))!;

    test('the same search keeps its own, whatever a later answer says', () => {
      expect(foldFor(thin, answer('fhw', 9))).toBe(thin);
      const closed = toggledFold(thin);
      expect(foldFor(closed, answer('FHW', 1))).toBe(closed);
    });

    test('a new search decides again, across the threshold either way', () => {
      expect(foldFor(thin, answer('fhw invoice', 9))).toMatchObject({open: false, closed: false});
      expect(foldFor(foldFor(null, answer('fhw', 9)), answer('fhw invoice', 4))).toMatchObject({open: true, closed: false});
    });

    test('a close holds while the same words are refined, and goes with them', () => {
      const closed = toggledFold(thin);
      expect(closed).toMatchObject({open: false, closed: true});
      const longer = foldFor(closed, answer('fhw invoice', 2))!;
      expect(longer).toMatchObject({open: false, closed: true, text: 'fhw invoice'});
      expect(foldFor(longer, answer('fhw inv', 3))).toMatchObject({open: false, closed: true});
      expect(foldFor(longer, answer('water', 2))).toMatchObject({open: true, closed: false});
      expect(foldFor(longer, answer('fhw invoice', 2, [{kind: 'type', value: 'statement', label: 'Statement'}]))).toMatchObject({open: true, closed: false});
    });

    test('opening it again by hand takes the close back, and opening one by hand is for that search', () => {
      const reopened = toggledFold(toggledFold(thin));
      expect(reopened).toMatchObject({open: true, closed: false});
      expect(foldFor(reopened, answer('fhw invoice', 9))).toMatchObject({open: false});
      const opened = toggledFold(foldFor(null, answer('renewal', 9))!);
      expect(opened).toMatchObject({open: true, closed: false});
      expect(foldFor(opened, answer('renewals', 9))).toMatchObject({open: false});
    });

    test('no search, no fold', () => {
      expect(foldFor(thin, null)).toBeNull();
    });
  });

  test('a partial search\'s fold says some of the words', () => {
    expect(mentionsLine(12, true)).toBe('12 more mention some of these words');
  });
});

const chips: SearchChip[] = [
  {kind: 'organisation', value: 'Northwind', label: 'Northwind'},
  {kind: 'type', value: 'rejection', label: 'Rejection'},
  {kind: 'date', from: '2026-03-01', to: '2026-04-01', label: 'Mar 2026'},
];

describe('what the field asks', () => {
  test.each<[string, SearchChip[], string, string[], string]>([
    ['chips: their labels, which read back as the same chips', chips, '', ['Northwind', 'Rejection', 'Mar 2026'], 'Northwind Rejection Mar 2026'],
    ['a question alone', [], 'When does my lease renewal need to be signed? ', ['When does my lease renewal need to be signed?'], 'When does my lease renewal need to be signed?'],
    ['chips, then words', chips.slice(0, 1), 'interview', ['Northwind', 'interview'], 'Northwind interview'],
    ['a Not chip after "!", as typed', [chips[0]!, {...chips[1]!, not: true}], 'invoice !proseware', ['Northwind', '!Rejection', 'invoice !proseware'], 'Northwind !Rejection invoice !proseware'],
  ])('%s', (_name, given, text, parts, question) => {
    expect(queryParts(given, text)).toEqual(parts);
    expect(alfredQuestion(given, text)).toBe(question);
  });

  test('a question asks its words in the order typed, though a chip formed mid-sentence', () => {
    expect(alfredQuestion(chips.slice(0, 1), 'when is my interview with ?', 'when is my interview with Northwind?')).toBe('when is my interview with Northwind?');
  });

  test('without the words as typed (an edit lost their order), chips come first as before', () => {
    expect(alfredQuestion(chips.slice(0, 1), 'interview', null)).toBe('Northwind interview');
  });
});

describe('what a suggestion\'s chips left out', () => {
  const rows = [{id: 1}, {id: 2}, {id: 3}];
  const reading = (more: number) => ({more, typed: 'renewal'}) as const;
  const out = (more: number) => ({total: 3, first_section: 3, reading: reading(more)});
  const none = new Set<number>();

  test('the line has the reading\'s number, and shows nothing until it opens', () => {
    expect(leftOutSection(rows, out(6), null, none)).toEqual({more: 6, rows: []});
    expect(leftOutSection(rows, out(6), {open: false, rows: [{id: 9}]}, none)).toEqual({more: 6, rows: []});
    expect(leftOutSection(rows, out(6), {open: true, rows: [{id: 9}]}, none)).toEqual({more: 6, rows: [{id: 9}]});
  });

  test.each([
    ['no reading', {total: 3, first_section: 3, reading: null}],
    ['none left out', out(0)],
    ['nothing searched', null],
  ])('no line with %s', (_name, given) => {
    expect(leftOutSection(rows, given, null, none).more).toBe(0);
  });

  test('it waits for what\'s above it, as the fold does, and a row taken out comes off its number', () => {
    expect(leftOutSection(rows.slice(0, 2), out(6), null, none).more).toBe(0);
    expect(leftOutSection(rows, out(6), {open: true, rows: [{id: 9}, {id: 10}]}, new Set([9]))).toEqual({more: 5, rows: [{id: 10}]});
  });
});

describe('a suggestion', () => {
  const organisation = chips[0]!;
  const type = chips[1]!;
  const date = chips[2]!;
  const not = {...type, not: true} as SearchChip;
  const nothing = new Set<string>();

  test.each<[string, SearchChip[], string, ReadonlySet<string>, boolean]>([
    // name, the field's chips, its text, what was turned down, whether a pause asks
    ['words', [], 'renewal', nothing, true],
    ['three letters are enough', [], 'jam', nothing, true],
    ['two aren\'t', [], 'hr', nothing, false],
    ['nor are spaces and marks', [], ' a - b ', nothing, false],
    ['a word in another script counts by its letters', [], 'ヤマト', nothing, true],
    ['a chip a suggestion left stands for the search\'s one reading', [organisation], 'renewal', nothing, false],
    ['a date chip the same', [date], 'renewal', nothing, false],
    ['a Not chip is the user\'s own, and asks', [not], 'renewal', nothing, true],
    ['text turned down', [], ' Renewal  terms ', new Set(['renewal terms']), false],
    ['other text', [], 'renewal', new Set(['renewal terms']), true],
  ])('%s', (_name, field, text, declined, asks) => {
    expect(asksForSuggestion(field, text, declined)).toBe(asks);
  });

  test('words a user turned down are the same words, spaced or cased otherwise', () => {
    expect(suggestionKey('  Lease   Renewal ')).toBe('lease renewal');
  });

  test('the same chips for the same rows are the same offer, whatever it\'s called in the log', () => {
    const offer = {id: 1, chips: [date], text: '', typed: 'march', undated: '', offers: [date], total: 2, hides: 1, words: 3};
    expect(sameSuggestion(offer, {...offer, id: 2})).toBe(true);
    expect(sameSuggestion(offer, {...offer, total: 3})).toBe(false);
    expect(sameSuggestion(offer, {...offer, chips: [organisation, date]})).toBe(false);
    expect(sameSuggestion(offer, null)).toBe(false);
    expect(sameSuggestion(null, null)).toBe(true);
  });
});

describe('a chip\'s word back', () => {
  const organisation = chips[0]!;
  const type = chips[1]!;
  const date = chips[2]!;

  test('what a suggestion makes stood for words, a date too; a Not chip is the user\'s own', () => {
    expect(([organisation, type, date, {...type, not: true}, {...date, not: true}] as SearchChip[]).map(standsForWords)).toEqual([true, true, true, false, false]);
  });

  test.each<[string, string, string, SearchChip[], string]>([
    // name, the words as typed, the field's text, the chips left, the text
    ['the last chip off: every word', 'gadget warranty', '', [], 'gadget warranty'],
    ['words a chip left still says stay out', 'northwind rejections', '', [type], 'northwind'],
    ['by its whole name, in any case', 'Northwind rejections', '', [organisation], 'rejections'],
    ['a word the chip doesn\'t say comes back beside it', 'bill from northwind', '', [organisation], 'bill from'],
    ['a word the reading kept stays, whatever the chips say', 'rejection letter', 'rejection', [type], 'rejection letter'],
    ['a date left says its month, so it stays out', 'rent march', 'rent', [date], 'rent'],
    ['a date gone gives its word back', 'northwind march', '', [organisation], 'march'],
    ['"quotes" and "!words" stay whole', '"lease renewal" !proseware northwind', '"lease renewal" !proseware', [], '"lease renewal" !proseware northwind'],
    ['an operator stays whole, its quoted value with it', 'from:"Sam Ortiz" rejections', 'from:"Sam Ortiz"', [type], 'from:"Sam Ortiz"'],
  ])('%s', (_name, typed, text, left, back) => {
    expect(wordsBack(typed, text, left)).toBe(back);
  });
});

describe('typedAfter: the field\'s words as typed, while it holds chips', () => {
  test.each<[string, string | null, string, string, string | null]>([
    // name, typed so far, the field's text before, after, typed now
    ['typing on at the end adds the new letters', 'when is my interview with Northwind ', 'when is my interview with ', 'when is my interview with ?', 'when is my interview with Northwind ?'],
    ['an edit before the end loses the order', 'Northwind interview', 'interview', 'intrview', null],
    ['once lost, it stays lost', null, 'interview', 'interview ', null],
    ['a new word after chips that took every word stands apart', 'northwind rejection', '', 'zebra', 'northwind rejection zebra'],
    ['only its first letter needs the gap', 'northwind rejection zebra', 'zebra', 'zebras', 'northwind rejection zebras'],
    ['nothing typed yet is nothing to add', 'northwind', '', '', 'northwind'],
  ])('%s', (_name, typed, before, after, now) => {
    expect(typedAfter(typed, before, after)).toBe(now);
  });
});

describe('answerItemWhen: an Answer card item row\'s day and time', () => {
  test.each([
    ['a timed event, this year', {date: '2026-10-09', start: '2026-10-10T02:00:00.000Z'}, 'Fri, Oct 9 · 7:00 PM'],
    ['all day or untimed, the day alone', {date: '2026-11-01', start: null}, 'Sun, Nov 1'],
    ['another year names it', {date: '2027-01-04', start: null}, 'Mon, Jan 4, 2027'],
  ])('%s', (_name, item, when) => {
    expect(answerItemWhen(item, Date.parse(SEED_NOW), SEED_TIME_ZONE)).toBe(when);
  });
});

describe('proposalHome: where the phone\'s proposal card says it would go', () => {
  const google = (id: number, name: string, fields: Partial<CalendarOut> = {}) =>
    ({id, provider: 'google', name, colour: 'peacock', visible: true, listed: true, writable: true, ...fields}) as CalendarOut;
  const calendars = [
    {id: 1, provider: 'todoist', name: 'Todoist', colour: null, visible: true, listed: true, writable: true} as CalendarOut,
    google(2, 'Holidays', {writable: false}),
    google(3, 'Hidden', {visible: false}),
    google(4, 'Personal', {colour: 'grape'}),
    google(5, 'Unlisted', {listed: false}),
  ];
  test.each([
    ['an event names its calendar', {kind: 'event', calendar_id: 3, project: null}, calendars, null, {name: 'Hidden', colour: 'peacock'}],
    ['an event naming none: the first visible one the user can write to', {kind: 'event', calendar_id: null, project: null}, calendars, null, {name: 'Personal', colour: 'grape'}],
    ['an event naming a read-only or unlisted calendar falls back too', {kind: 'event', calendar_id: 5, project: null}, calendars, null, {name: 'Personal', colour: 'grape'}],
    ['an event while the calendars come', {kind: 'event', calendar_id: 4, project: null}, undefined, null, null],
    ['an event with nowhere to go', {kind: 'event', calendar_id: null, project: null}, [calendars[1]!], null, null],
    ['a task names its project', {kind: 'task', calendar_id: null, project: 'Home'}, calendars, 'Inbox', {name: 'Home', colour: null}],
    ['a task naming none: the default project', {kind: 'task', calendar_id: null, project: null}, calendars, 'Inbox', {name: 'Inbox', colour: null}],
    ['a task before the projects come', {kind: 'task', calendar_id: null, project: null}, undefined, null, {name: 'Todoist', colour: null}],
  ] as const)('%s', (_name, item, list, defaultProject, home) => {
    expect(proposalHome(item, list, defaultProject)).toEqual(home);
  });
});

const turn = (fields: Partial<AnswerOut>): AnswerOut => ({
  conversation_id: 1, turn_id: 1, at: SEED_NOW, question: 'q', answer: null, emphasis: [], sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false, ...fields,
});
const source = (id: number) => ({message_id: id, account_id: 1, subject: 's', organisation: null, from_name: 'f', received_at: SEED_NOW, pinned: false});

describe('readerMarks: what the open email highlights', () => {
  const lease = turn({answer: 'By Oct 31, 2026, per Parkside\'s Sep 30 email.', emphasis: [{start: 3, end: 15}], sources: [source(27)]});
  const rent = turn({turn_id: 2, answer: '$2,140 a month, up from $2,060.', emphasis: [{start: 0, end: 6}], sources: [source(27)]});
  const results = [result({id: 27, reasons: [{field: 'subject', label: 'Subject lease renewal', matched: ['lease', 'renewal']}, {field: 'body', label: 'Body signed', matched: ['signed']}]})];
  test.each<[string, number | null, AnswerOut[], string[]]>([
    ['the answers it\'s a source of: their bold phrases (board 07)', 27, [lease, rent], ['Oct 31, 2026', '$2,140']],
    ['else the words the search matched in it (board 06)', 27, [], ['lease', 'renewal', 'signed']],
    ['an answer about another email doesn\'t count', 27, [turn({answer: 'x', emphasis: [{start: 0, end: 1}], sources: [source(9)]})], ['lease', 'renewal', 'signed']],
    ['an email that isn\'t a result', 5, [], []],
    ['nothing open', null, [lease], []],
  ])('%s', (_name, open, turns, marks) => {
    expect(readerMarks(open, results, turns)).toEqual(marks);
  });
});

describe('the Answer card\'s lines', () => {
  test('a turn shows its question when it\'s a follow-up, or the card is about an email', () => {
    expect([showsQuestion(0, false), showsQuestion(1, false), showsQuestion(0, true)]).toEqual([false, true, true]);
  });
  test.each<[string[], string | null]>([
    [[], null],
    [['lease renewal'], 'Searched “lease renewal”'],
    [['Northwind · Rejection · Mar 2026', 'northwind'], 'Searched “Northwind · Rejection · Mar 2026” and “northwind”'],
    [['a', 'b', 'c'], 'Searched “a”, “b” and “c”'],
  ])('what it searched: %j', (searched, line) => {
    expect(searchedLine(searched)).toBe(line);
  });
});

describe('a task proposal\'s project', () => {
  const projects = [{name: 'Inbox'}, {name: 'School'}, {name: 'Home'}];
  test.each<[string, boolean, ReturnType<typeof projectChoice>]>([
    ['', false, {project: null, create_project: false}],
    ['School', false, {project: 'School', create_project: false}],
    ['  school ', false, {project: 'School', create_project: false}],
    ['Work', true, {project: 'Work', create_project: true}],
    ['Wrok', false, {problem: 'No project named “Wrok”, pick one or create it'}],
    ['home', true, {project: 'Home', create_project: false}],
  ])('%j (New project picked: %s)', (text, create, choice) => expect(projectChoice(text, projects, create)).toEqual(choice));
  test('the menu: names holding what\'s typed, any case; New project only when none is exact', () => {
    expect(projectMatches('o', projects).map(project => project.name)).toEqual(['Inbox', 'School', 'Home']);
    expect(projectMatches('SCH', projects).map(project => project.name)).toEqual(['School']);
    expect(projectMatches('', projects)).toHaveLength(3);
    expect([namesProject('school', projects), namesProject('Scho', projects)]).toEqual([true, false]);
  });
  // Names starting with what's typed come first, then those with a word starting with it, then
  // those merely holding it, each in list order, so the menu's first row is what the line reads.
  test.each<[string, string[]]>([
    ['ho', ['Home', 'School']],
    ['h', ['Home', 'School']],
    ['sch', ['School']],
    ['o', ['Inbox', 'School', 'Home']],
    ['', ['Inbox', 'School', 'Home']],
  ])('the menu ranks %j: %j', (text, names) => expect(projectMatches(text, projects).map(project => project.name)).toEqual(names));
  test.each<[string, string[], string[]]>([
    ['pro', ['Approvals', 'Side projects', 'Projects'], ['Projects', 'Side projects', 'Approvals']],
    ['job', ['Odd jobs', 'Jobs', 'Bluejobs board'], ['Jobs', 'Odd jobs', 'Bluejobs board']],
    ['cal', ['Local', 'Club-calendar', 'Calendar'], ['Calendar', 'Club-calendar', 'Local']],
    ['  JOB ', ['Odd jobs', 'Jobs'], ['Jobs', 'Odd jobs']],
    ['x', ['Jobs'], []],
  ])('%j among %j ranks %j', (text, names, ranked) => expect(rankMatches(text, names.map(name => ({name})), one => one.name).map(one => one.name)).toEqual(ranked));
  // Once New project is picked for a name, the menu doesn't offer it again.
  test.each<[string, boolean, string[]]>([
    ['', false, ['Inbox', 'School', 'Home']],
    ['o', false, ['Inbox', 'School', 'Home', 'New project “o”']],
    ['ho', false, ['Home', 'School', 'New project “ho”']],
    ['school', false, ['School']],
    ['Work', false, ['New project “Work”']],
    ['Work', true, []],
    ['Hom', true, ['Home']],
  ])('the menu for %j (New picked: %s)', (text, isNew, labels) => {
    expect(projectMenu(text, projects, isNew).map(choice => (choice.isNew ? `New project “${choice.name}”` : choice.name))).toEqual(labels);
  });
});

describe('prefillMissLine: the red line when a proposal\'s prefill didn\'t come, and its hover', () => {
  test.each<[Parameters<typeof prefillMissLine>[0], string, string | null]>([
    [{slow: true}, 'Failed to prefill, Claude took too long', 'No answer within 1.5 s, so the fields are filled from the email by Setpoint'],
    [{unreachable: true}, 'Failed to prefill, can’t reach Setpoint', null],
    [{reason: 'refused', status: 429}, 'Failed to prefill, Claude didn’t answer (429)', 'Rate limited: Anthropic is limiting requests for now'],
    [{reason: 'refused', status: 529}, 'Failed to prefill, Claude didn’t answer (529)', 'Anthropic is overloaded right now'],
    [{reason: 'refused', status: 503}, 'Failed to prefill, Claude didn’t answer (503)', 'Trouble on Anthropic’s side'],
    [{reason: 'refused', status: 401}, 'Failed to prefill, Claude didn’t answer (401)', 'Anthropic refused the key. Check it in Settings › AI'],
    [{reason: 'refused', status: 400}, 'Failed to prefill, Claude didn’t answer (400)', 'Anthropic refused the request'],
    [{reason: 'unreachable', status: null}, 'Failed to prefill, can’t reach Anthropic', 'Anthropic didn’t answer in time, or couldn’t be reached'],
    [{reason: 'unusable', status: null}, 'Failed to prefill, Claude’s answer was unusable', 'Its answer had no title Setpoint could use'],
  ])('%j', (miss, line, tip) => {
    expect(prefillMissLine(miss)).toEqual({line, tip});
  });
});

describe('failedLine: a failed Create, in the provider\'s own sentence or its trouble', () => {
  test.each<[Parameters<typeof failedLine>, string]>([
    [['google_calendar', 'The calendar is read-only. (403 Forbidden)'], 'The calendar is read-only.'],
    [['todoist', 'Scheduled maintenance (503 Service Unavailable)'], 'Todoist is down (scheduled maintenance).'],
    [['todoist', null], 'It wasn’t created.'],
    [[null, 'Can’t reach Setpoint'], 'Can’t reach Setpoint.'],
  ])('%j', (args, line) => {
    expect(failedLine(...args)).toBe(line);
  });
});

describe('calendar results', () => {
  test('Upcoming, then Past, leaving out an empty heading', () => {
    const groups = (flags: boolean[]) => calendarResultGroups(flags.map((upcoming, index) => ({upcoming, index})))
      .map(group => `${group.heading} ${group.results.map(result => result.index).join(',')}`);
    expect(groups([true, true, false])).toEqual(['Upcoming 0,1', 'Past 2']);
    expect(groups([false, false])).toEqual(['Past 0,1']);
    expect(groups([])).toEqual([]);
  });

  test.each<[string, {day: string; year: string | null}]>([
    ['2026-10-09', {day: 'Oct 9', year: null}],
    ['2025-03-14', {day: 'Mar 14', year: '2025'}],
  ])('the day column for %s', (date, expected) => {
    expect(resultDay(date, '2026-10-07')).toEqual(expected);
  });

  const item = (fields: Partial<ItemOut>): ItemOut => ({
    key: '1', id: 1, calendar_id: 1, kind: 'event', title: 'Item', time_zone: zone, recurring: false, recurrence: null, occurrence_start: null,
    place: null, address: null, attendees: [], reminders: [], leave_reminder: false, leave_buffer: null, project: null, done: false, done_at: null, can_reopen: false, command: null,
    all_day: false, starts_at: null, ends_at: null, start_date: null, end_date: null, due_date: null, due_at: null, read_only: false, birthday: false, due_string: null,
    time_to_leave: null, push: null, colour: null, labels: [], repeat: null, link: null, transparency: 'opaque', description: null, subtasks: [], parent_id: null, ...fields,
  });
  test.each<[string, ItemOut, string | null, string]>([
    ['an event: its time and place', item({starts_at: '2026-10-10T02:00:00.000Z', ends_at: '2026-10-10T04:00:00.000Z', place: 'Blue Door'}), null, '7:00 – 9:00 PM · Blue Door'],
    ['an address alone: its street', item({starts_at: '2026-10-10T02:00:00.000Z', ends_at: '2026-10-10T04:00:00.000Z', address: '2118 Sunset Blvd, Los Angeles, CA 90026'}), null, '7:00 – 9:00 PM · 2118 Sunset Blvd'],
    ['no place: its calendar', item({starts_at: '2026-10-09T21:30:00.000Z', ends_at: '2026-10-09T22:30:00.000Z'}), null, '2:30 – 3:30 PM · Personal'],
    ['a series: its rule in words', item({starts_at: '2026-10-09T14:00:00.000Z', ends_at: '2026-10-09T15:00:00.000Z', recurring: true}), 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR', '7:00 – 8:00 AM · Weekly on Mon, Wed, Fri · Personal'],
    ['an all-day event', item({all_day: true, start_date: '2026-10-12', end_date: '2026-10-13'}), null, 'All day · Personal'],
    ['a task: its repeat and project', item({kind: 'task', due_date: '2026-10-12', project: 'Home', repeat: 'every mon', recurring: true}), null, 'Every Monday · Home'],
  ])('the line: %s', (_name, shown, rule, expected) => {
    expect(calendarResultLine({item: shown, rule, date: '2026-10-09'}, 'Personal', zone)).toBe(expected);
  });
});

describe('finishedWords: what a pause chips, leaving the word still being typed', () => {
  test.each<[string, string, {words: string; last: string} | null]>([
    ['the words before the last', 'northwind rejection march', {words: 'northwind rejection ', last: 'march'}],
    ['one word: nothing finished', 'northwind', null],
    ['a space at the end: the field takes the chips itself', 'northwind ', null],
    ['leading spaces don\'t count', '  northwind mar', {words: 'northwind ', last: 'mar'}],
    ['an open quote waits', '"renewal offer', null],
    ['a closed quote is finished', '"renewal offer" mar', {words: '"renewal offer" ', last: 'mar'}],
  ])('%s', (_, text, expected) => {
    expect(finishedWords(text)).toEqual(expected);
  });
});

describe('the Answer card while Alfred works, and its sources', () => {
  const search = {tool: 'search_mail', query: 'lease'} as const;
  const read = {tool: 'get_email', from: 'Parkside Apartments'} as const;
  test.each<[string, Parameters<typeof withStep>[0], Parameters<typeof withStep>[1], ReturnType<typeof withStep>]>([
    ['the first step', [], search, [search]],
    ['nothing yet', [], null, []],
    ['the same step polled again: once', [search], {...search}, [search]],
    ['a new step after it', [search], read, [search, read]],
    ['a search again after reading: twice', [search, read], search, [search, read, search]],
  ])('withStep: %s', (_name, trail, step, next) => {
    expect(withStep(trail, step)).toEqual(next);
  });

  const ids = (count: number) => Array.from({length: count}, (_, index) => index + 1);
  test.each<[string, number, boolean, number[], string | null]>([
    ['five or fewer show whole, with no button', 5, false, ids(5), null],
    ['more than five: the first five and Show all', 26, false, ids(5), 'Show all 26'],
    ['shown all: every one and Show fewer', 26, true, ids(26), 'Show fewer'],
    ['six: the first five and Show all 6', 6, false, ids(5), 'Show all 6'],
  ])('shownSources: %s', (_name, count, all, shown, more) => {
    expect(shownSources(ids(count), all)).toEqual({shown, more});
  });
});

describe('what the end of the list asks for next: the next page, the left-out rows under an open fold, or nothing', () => {
  const out = (next_offset: number | null, first_section = 0) => ({total: 60, first_section, next_offset});
  test.each([
    ['the first section still paging: its next page', out(50), false, 50, false, 'more'],
    ['before the first answer: the left-out rows, which have none yet', null, false, 0, false, 'left-out'],
    ['the first section all shown under a closed fold: nothing, the rows under it wait', out(60, 60), false, 60, false, null],
    ['the fold open with more under it: the left-out rows', out(60, 60), false, 60, true, 'left-out'],
    ['a fold that starts open, its pages still coming: the next page', out(50, 3), true, 50, false, 'more'],
    ['a fold that starts open, every page in: the left-out rows', out(null, 3), true, 63, false, 'left-out'],
  ] as const)('%s', (_, answer, mentions, shown, moreLeftOut, ask) => expect(nextAsk(answer, mentions, shown, moreLeftOut)).toBe(ask));
});

describe('the field\'s operators', () => {
  /** The text with each mark in [brackets]. */
  const marks = (text: string) => marked(text, operatorMarks(text));

  test.each([
    ['from:pat lease', '[from:pat] lease'],
    ['-from:pat lease', '[-from:pat] lease'],
    ['from:-indeed', '[from:-indeed]'],
    ['subject:"lease renewal" x', '[subject:"lease renewal"] x'],
    ['lease from:"Sam', 'lease [from:"Sam]'],
    ['from: has:pdf is:starred foo:bar before:2026/13/40 -renewal follow-up', 'from: has:pdf is:starred foo:bar before:2026/13/40 -renewal follow-up'],
  ])('%s marks %s', (text, expected) => {
    expect(marks(text)).toBe(expected);
  });

  test('two marks a space apart stay two', () => {
    expect(operatorMarks('from:pat has:attachment')).toEqual([{start: 0, end: 8}, {start: 9, end: 23}]);
  });

  test.each<[string, number, ReturnType<typeof operatorAt>]>([
    ['from:sa', 7, {start: 0, end: 7, not: false, name: 'from', query: 'sa', head: 'from:'}],
    ['lease from:', 11, {start: 6, end: 11, not: false, name: 'from', query: '', head: 'from:'}],
    ['from:sam lease', 7, {start: 0, end: 8, not: false, name: 'from', query: 'sa', head: 'from:'}],
    ['-to:sa', 6, {start: 0, end: 6, not: true, name: 'to', query: 'sa', head: '-to:'}],
    ['from:-sa', 8, {start: 0, end: 8, not: true, name: 'from', query: 'sa', head: 'from:-'}],
    ['from:"Sam O', 11, {start: 0, end: 11, not: false, name: 'from', query: 'Sam O', head: 'from:'}],
    ['HAS:a', 5, {start: 0, end: 5, not: false, name: 'has', query: 'a', head: 'HAS:'}],
    ['subject:lea', 11, null],
    ['before:2026', 11, null],
    ['from:sam ', 9, null],
    ['fro', 3, null],
  ])('%s at %i', (text, caret, expected) => {
    expect(operatorAt(text, caret)).toEqual(expected);
  });

  test('has: and is: offer their values by what\'s typed', () => {
    expect(operatorValues('has', '')).toEqual(['attachment', 'file']);
    expect(operatorValues('has', 'F')).toEqual(['file']);
    expect(operatorValues('is', 'un')).toEqual(['unread']);
    expect(operatorValues('is', 'x')).toEqual([]);
  });

  test.each([
    ['from:sa', 7, 'sam.ortiz@example.org', 'from:sam.ortiz@example.org ', 27],
    ['lease from:-sa x', 14, 'sam.ortiz@example.org', 'lease from:-sam.ortiz@example.org x', 34],
    ['-to:sa', 6, 'sam@x.org', '-to:sam@x.org ', 14],
    ['has:', 4, 'attachment', 'has:attachment ', 15],
  ])('a pick in %s', (text, caret, value, next, at) => {
    expect(withOperatorPick(text, operatorAt(text, caret)!, value)).toEqual({text: next, caret: at});
  });
});

describe('proposalSummary: Alfred\'s chip\'s line for what he set beyond the title, day, times and place', () => {
  const item = {kind: 'event' as const, calendar_id: 2, title: 'Dentist', all_day: false, starts_at: '2026-10-13T22:00:00.000Z', ends_at: '2026-10-13T23:00:00.000Z', start_date: null, end_date: null, due_date: null, due_at: null, time_zone: zone, place: null, project: null};
  const proposal = (fields: Partial<ProposalOut['item']>, alfred: ProposalOut['alfred']): ProposalOut => ({kind: 'event', message_id: null, from_email: [], conflict: null, item: {...item, ...fields}, ...(alfred ? {alfred} : {})});
  test.each<[string, ProposalOut, {now: string; was: string | null} | null]>([
    ['nothing more set: no line', proposal({}, undefined), null],
    ['his calendar, colour and description aren\'t on it', proposal({colour: 'tomato', description: 'Bring the card'}, ['calendar', 'colour', 'description']), null],
    ['repeat, reminders and Time to Leave, in that order', proposal({recurrence: 'RRULE:FREQ=WEEKLY;BYDAY=TU', reminders: [30, 10], leave_reminder: true}, ['repeat', 'reminders', 'leave_reminder']), {now: 'Weekly on Tuesday · 10 min, 30 min before · Time to Leave', was: null}],
    ['Time to Leave with his own buffer', proposal({leave_reminder: true, leave_buffer: 17}, ['leave_reminder']), {now: 'Time to Leave · 17 min buffer', was: null}],
    ['only what he set', proposal({recurrence: 'RRULE:FREQ=DAILY', reminders: [30]}, ['reminders']), {now: '30 min before', was: null}],
    ['a task\'s repeat in Todoist\'s words', {...proposal({}, ['repeat']), kind: 'task', item: {...item, kind: 'task', starts_at: null, ends_at: null, due_date: '2026-10-09', repeat: 'every fri'}}, {now: 'Every Friday', was: null}],
  ])('%s', (_name, given, expected) => {
    expect(proposalSummary(given, zone)).toEqual(expected);
  });

  test('a change says the fields it changes as they become, and as they were', () => {
    const was = {reminders: [10], recurrence: null, leave_reminder: false} as unknown as ItemOut;
    const change = {...proposal({reminders: [60], recurrence: null}, undefined), change: {item: {...item, ...was} as ItemOut, changes: {reminders: [60]}, scope: 'this' as const}};
    expect(proposalSummary(change, zone)).toEqual({now: '1 hour before', was: '10 min before'});
    const cleared = {...change, item: {...change.item, reminders: []}, change: {...change.change, changes: {reminders: []}}};
    expect(proposalSummary(cleared, zone)).toEqual({now: 'No reminders', was: '10 min before'});
  });
});

describe('offersReminder: which of Alfred\'s proposals can be set as a reminder instead', () => {
  const item = {kind: 'task' as const, calendar_id: 9, title: 'Call the plumber', all_day: true, starts_at: null, ends_at: null, start_date: null, end_date: null, due_date: '2026-10-13', due_at: null, time_zone: zone, place: null, project: null};
  const task: ProposalOut = {kind: 'task', message_id: null, from_email: [], conflict: null, item};
  const event: ProposalOut = {...task, kind: 'event', item: {...item, kind: 'event', all_day: false, starts_at: '2026-10-13T22:00:00.000Z', ends_at: '2026-10-13T23:00:00.000Z', due_date: null}};
  const change = {item: {...item, id: 4} as unknown as ItemOut, changes: {title: 'Call the plumber back'}, scope: 'this' as const};
  test.each<[string, ProposalOut, boolean]>([
    ['a new task from the user\'s words, with a day', task, true],
    ['the same with a time', {...task, item: {...item, due_at: '2026-10-13T22:30:00.000Z'}}, true],
    ['a task with no day', {...task, item: {...item, due_date: null}}, false],
    ['a repeating task (a reminder doesn\'t repeat)', {...task, item: {...item, repeat: 'every tue'}}, false],
    ['an event', event, false],
    ['a change to an existing task', {...task, change}, false],
    ['a task from an email', {...task, message_id: 12, from_email: ['title']}, false],
    ['one already acted on', {...task, acted: true}, false],
    ['one replaced by a later answer', {...task, replaced: true}, false],
  ])('%s', (_name, proposal, expected) => {
    expect(offersReminder(proposal)).toBe(expected);
  });

  test.each<[string, string, string | null, boolean]>([
    ['a later day', '2026-10-13', null, false],
    ['today with no time is 9:00 AM, already past at 9:12', '2026-10-07', null, true],
    ['today at a later time', '2026-10-07', '2026-10-07T17:00:00.000Z', false],
    ['today at a time already past', '2026-10-07', '2026-10-07T16:00:00.000Z', true],
  ])('reminderPassed: %s', (_name, day, at, expected) => {
    expect(reminderPassed(day, at, Date.parse(SEED_NOW), zone)).toBe(expected);
  });
});

describe('shownProposals and replacedTurns: a later proposal replaces an earlier one not created or saved', () => {
  const dentist = {kind: 'event', message_id: null, from_email: [], conflict: null, item: {title: 'Dentist'}} as unknown as ProposalOut;
  const turn = (turnId: number, proposals: ProposalOut[]) => ({turn_id: turnId, proposals} as AnswerOut);
  const shown = (turns: AnswerOut[], acted: string[] = []) => shownProposals(turns, new Set(acted)).map(list => list.map(one => `${one.turn_id}:${one.index}`));
  test.each<[string, AnswerOut[], string[], string[][], boolean[]]>([
    ['one proposal stands', [turn(1, [dentist])], [], [['1:0']], [false]],
    ['a later proposal replaces it', [turn(1, [dentist]), turn(2, [dentist])], [], [[], ['2:0']], [true, false]],
    ['a later answer without one leaves it', [turn(1, [dentist]), turn(2, [])], [], [['1:0'], []], [false, false]],
    ['created here, it isn\'t replaced (its chip has folded away)', [turn(1, [dentist]), turn(2, [dentist])], ['1:0'], [['1:0'], ['2:0']], [false, false]],
    ['read back replaced, it\'s gone', [turn(1, [{...dentist, replaced: true}]), turn(2, [dentist])], [], [[], ['2:0']], [true, false]],
    ['read back created, it\'s gone and its line isn\'t muted', [turn(1, [{...dentist, acted: true}]), turn(2, [dentist])], [], [[], ['2:0']], [false, false]],
    ['a turn without one isn\'t muted', [turn(1, [])], [], [[]], [false]],
  ])('%s', (_name, turns, acted, expected, muted) => {
    expect(shown(turns, acted)).toEqual(expected);
    expect(replacedTurns(turns, new Set(acted))).toEqual(muted);
  });
});

describe('shownChoices: which answers show their choices as buttons', () => {
  const CHOICES = ['Dentist · Tue 3:00 PM', 'Cleaning · Thu 10:00 AM'];
  const asked = {choices: CHOICES, stopped: false};
  const plain = {choices: [], stopped: false};
  test.each<[string, {choices?: string[]; stopped: boolean}[], number, {waiting: boolean; readOnly: boolean}, string[]]>([
    ['the latest, with choices', [plain, asked], 1, {waiting: false, readOnly: false}, CHOICES],
    ['one with a later turn', [asked, plain], 0, {waiting: false, readOnly: false}, []],
    ['one with none', [plain], 0, {waiting: false, readOnly: false}, []],
    ['one saved before choices were kept', [{stopped: false}], 0, {waiting: false, readOnly: false}, []],
    ['the latest while a reply is on its way', [asked], 0, {waiting: true, readOnly: false}, []],
    ['a stopped one', [{choices: CHOICES, stopped: true}], 0, {waiting: false, readOnly: false}, []],
    ['one in an archived chat', [asked], 0, {waiting: false, readOnly: true}, []],
  ])('%s', (_name, turns, index, state, shown) => {
    expect(shownChoices(turns, index, state)).toEqual(shown);
  });
});
