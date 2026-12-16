// The composer's pure rules as tables: when an email has anyone for Reply all (the server's own fill
// rule), what a typed or pasted recipient is, a chip's words, the reply's quote and its line, and
// how the composer's windows fold and hide when they don't all fit, what attachments weigh, and when
// Send asks first.
import type {FromOut, MessageOut, Recipient} from '@setpoint/shared';
import {attachmentsTotal, megabytes, SEED_TIME_ZONE} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {alfredWindowWidth, arrangeWindows, canRedo, canUndo, chipLabel, emptyDraft, fillAround, forwardLines, elsewhereLine, elsewhereWords, hasOthers, namesInWords, NO_VERSIONS, placeWindows, quoteOf, readRecipient, readRecipients, recordVersion, redoVersion, replyLine, sendWarning, undoVersion, withRecipients, writePlaceholder} from '../src/logic/composer.ts';
import type {ElsewhereLine, Versions} from '../src/logic/composer.ts';

const FROM: FromOut = {
  accounts: [
    {account_id: 1, addresses: [{address: 'user@example.com', name: 'User', primary: true}, {address: 'alias@example.com', name: null, primary: false}]},
    {account_id: 2, addresses: [{address: 'user@work.example.org', name: null, primary: true}]},
  ],
  default_account_id: 1,
};
const SAM: Recipient = {name: 'Sam Lee', address: 'sam@example.org'};
const JUNE: Recipient = {name: 'June Park', address: 'june@example.org'};
const ME: Recipient = {name: 'User', address: 'user@example.com'};
const WORK: Recipient = {name: null, address: 'user@work.example.org'};

type Email = Pick<MessageOut, 'account_id' | 'from_name' | 'from_address' | 'subject'> & Partial<Pick<MessageOut, 'to' | 'cc' | 'reply_to'>>;
const email = (fields: Partial<Email>): Email => ({account_id: 1, from_name: 'Sam Lee', from_address: SAM.address, subject: 'Dinner', ...fields});

describe('Reply all', () => {
  test.each<[string, Email, boolean]>([
    ['to the user alone', email({to: [ME], cc: []}), false],
    ['another in To', email({to: [ME, JUNE], cc: []}), true],
    ['another in Cc', email({to: [ME], cc: [JUNE]}), true],
    ['only the user\'s other addresses, an alias and another account\'s, are no one', email({to: [ME, {name: null, address: 'Alias@Example.com'}], cc: [WORK]}), false],
    ['the sender named again in Cc is no one more', email({to: [ME], cc: [SAM]}), false],
    ['recipients not known yet count as none', email({}), false],
    ['mail the user sent to two people answers both with Reply', email({from_name: 'User', from_address: ME.address, to: [SAM, JUNE], cc: []}), false],
    ['mail the user sent with a Cc', email({from_name: 'User', from_address: ME.address, to: [SAM], cc: [JUNE]}), true],
  ])('%s', (_name, message, expected) => {
    expect(hasOthers(message, FROM)).toBe(expected);
  });

  test('not before From has loaded', () => {
    expect(hasOthers(email({to: [ME, JUNE]}), undefined)).toBe(false);
  });
});

describe('a typed recipient', () => {
  test.each<[string, string, Recipient | null]>([
    ['an address, lowered', ' Sam@Example.org ', {name: null, address: 'sam@example.org'}],
    ['a trailing comma', 'sam@example.org,', {name: null, address: 'sam@example.org'}],
    ['a name and an address', 'Sam Lee <sam@example.org>', SAM],
    ['a quoted name', '"Lee, Sam" <sam@example.org>', {name: 'Lee, Sam', address: 'sam@example.org'}],
    ['an empty name', '<sam@example.org>', {name: null, address: 'sam@example.org'}],
    ['no domain', 'sam@example', null],
    ['words', 'Sam Lee', null],
    ['nothing', '  ', null],
  ])('%s', (_name, typed, expected) => {
    expect(readRecipient(typed)).toEqual(expected);
  });

  test('several pasted at once: each address a recipient, the rest left as typed', () => {
    expect(readRecipients('Sam Lee <sam@example.org>, "Park, June" <june@example.org>; not one\nravi@example.org')).toEqual({
      recipients: [SAM, {name: 'Park, June', address: 'june@example.org'}, {name: null, address: 'ravi@example.org'}], rest: 'not one',
    });
  });

  test('a chip reads the name, else the address; a field takes each address once', () => {
    expect([SAM, {name: ' ', address: 'x@example.org'}].map(chipLabel)).toEqual(['Sam Lee', 'x@example.org']);
    expect(withRecipients([SAM], [{name: null, address: SAM.address}, JUNE, JUNE])).toEqual([SAM, JUNE]);
  });
});

describe('the quote', () => {
  test('its line names the day in the owner\'s zone and the sender, else the address', () => {
    expect(replyLine({from_name: 'Sam Lee', from_address: SAM.address, received_at: '2026-10-05T19:40:00Z'}, SEED_TIME_ZONE)).toBe('On Oct 5, 2026, Sam Lee wrote:');
    expect(replyLine({from_name: '', from_address: SAM.address, received_at: '2026-10-06T06:30:00Z'}, SEED_TIME_ZONE)).toBe('On Oct 5, 2026, sam@example.org wrote:');
  });

  test('an HTML email is read as rich text, nothing of its page kept; plain text keeps its paragraphs and lines', () => {
    expect(quoteOf({body_html: '<style>p{}</style><p>Blue Door at <b>7</b>?</p><script>x()</script>', body_text: ''})).toEqual([
      {type: 'paragraph', runs: [{text: 'Blue Door at ', marks: [], href: null}, {text: '7', marks: ['bold'], href: null}, {text: '?', marks: [], href: null}]},
    ]);
    expect(quoteOf({body_html: null, body_text: 'Hey!\nDinner?\n\nSam'})).toEqual([
      {type: 'paragraph', runs: [{text: 'Hey!\nDinner?', marks: [], href: null}]},
      {type: 'paragraph', runs: [{text: 'Sam', marks: [], href: null}]},
    ]);
  });
});

describe('a draft still as the server filled it, which closing leaves out of Drafts (the rule\'s own table is the server\'s draftFill test)', () => {
  const words = [{type: 'paragraph' as const, runs: [{text: 'Hi', marks: [], href: null}]}];
  const dinner = email({to: [ME, JUNE], cc: []});
  const blank = {kind: 'new' as const, to: [] as Recipient[], cc: [] as Recipient[], bcc: [] as Recipient[], subject: '', body: [], quote: null, removed_attachments: [], send: null};
  const reply = {...blank, kind: 'reply' as const, to: [SAM], subject: 'Re: Dinner'};
  test.each<[string, Parameters<typeof emptyDraft>[0], Email | undefined, FromOut | undefined, boolean]>([
    ['a new message with nothing, before anything loads', blank, undefined, undefined, true],
    ['a new message with a subject', {...blank, subject: 'Lunch'}, undefined, undefined, false],
    ['a reply as its email fills it', reply, dinner, FROM, true],
    ['a reply to all as its email fills it', {...reply, kind: 'reply_all', to: [SAM, JUNE]}, dinner, FROM, true],
    ['a reply only re-addressed', {...reply, to: [JUNE]}, dinner, FROM, false],
    ['a reply with words', {...reply, body: words}, dinner, FROM, false],
    ['a forward as its email fills it', {...blank, kind: 'forward', subject: 'Fwd: Dinner'}, dinner, FROM, true],
    ['a reply whose email isn\'t loaded counts as written', reply, undefined, FROM, false],
    ['a reply before From loads counts as written', reply, dinner, undefined, false],
    ['a reply to mail the user sent, back to its own recipients', {...reply, to: [JUNE]}, email({from_name: 'User', from_address: ME.address, to: [JUNE], cc: []}), FROM, true],
    ['a reply with only a file', {...reply, files: [{id: 1, filename: 'Notes.txt', mime_type: 'text/plain', size_bytes: 12}]}, dinner, FROM, false],
  ])('%s', (_name, draft, message, from, expected) => {
    expect(emptyDraft(draft, message, from)).toBe(expected);
  });
});

describe('Attachments\' weight', () => {
  const MB = 1024 * 1024;
  test.each<[string, Parameters<typeof attachmentsTotal>, number]>([
    ['nothing', [[], [], []], 0],
    ['the user\'s own files', [[{size_bytes: 2 * MB}, {size_bytes: 3 * MB}], [], []], 5 * MB],
    ['a forward\'s originals with the user\'s files', [[{size_bytes: 2 * MB}], [{id: 7, size_bytes: 20 * MB}, {id: 8, size_bytes: MB}], []], 23 * MB],
    ['an original taken off doesn\'t count', [[{size_bytes: 2 * MB}], [{id: 7, size_bytes: 20 * MB}, {id: 8, size_bytes: MB}], [7]], 3 * MB],
    ['a removed id that isn\'t an original changes nothing', [[], [{id: 7, size_bytes: MB}], [99]], MB],
  ])('%s', (_name, args, expected) => {
    expect(attachmentsTotal(...args)).toBe(expected);
  });

  test.each([[0, '0 MB'], [MB, '1 MB'], [25.5 * MB, '25.5 MB'], [12.44 * MB, '12.4 MB'], [26 * MB + 1, '26 MB']])('%d bytes read %s', (bytes, words) => {
    expect(megabytes(bytes)).toBe(words);
  });
});

describe('a forward\'s header lines, as the server writes them', () => {
  const email = {from_name: 'Dana Whitfield', from_address: 'dana@example.org', subject: 'Lease renewal terms', received_at: '2026-09-30T21:15:00Z'};
  test.each<[string, Parameters<typeof forwardLines>[0], string[]]>([
    ['with To and Cc', {...email, to: [ME], cc: [JUNE, {name: null, address: 'office@example.org'}]}, [
      '---------- Forwarded message ---------', 'From: Dana Whitfield <dana@example.org>', 'Date: Wed, Sep 30, 2026 at 2:15 PM', 'Subject: Lease renewal terms',
      'To: User <user@example.com>', 'Cc: June Park <june@example.org>, office@example.org',
    ]],
    ['a name with spaces round it is trimmed, as the server trims it', {...email, to: [{name: '  June Park ', address: 'june@example.org'}], cc: [{name: ' ', address: 'office@example.org'}]}, [
      '---------- Forwarded message ---------', 'From: Dana Whitfield <dana@example.org>', 'Date: Wed, Sep 30, 2026 at 2:15 PM', 'Subject: Lease renewal terms',
      'To: June Park <june@example.org>', 'Cc: office@example.org',
    ]],
    ['no name, recipients not known', {...email, from_name: ' '}, [
      '---------- Forwarded message ---------', 'From: dana@example.org', 'Date: Wed, Sep 30, 2026 at 2:15 PM', 'Subject: Lease renewal terms',
    ]],
  ])('%s', (_name, message, expected) => {
    expect(forwardLines(message, SEED_TIME_ZONE)).toEqual(expected);
  });
});

describe('the composer\'s windows, when they don\'t all fit', () => {
  // Keys 1, 2, 3… popped out in that order; `touched` says which was touched longest ago.
  const windows = (touched: number[], minimized: number[] = []) => touched.map((at, index) => ({key: index + 1, touched: at, minimized: minimized.includes(index + 1)}));
  test.each<[string, ReturnType<typeof windows>, number, {fold: number[]; hidden: number[]}, boolean?]>([
    ['two fit side by side', windows([1, 2]), 1200, {fold: [], hidden: []}],
    // 560 × 3 + 2 gaps is 1704; folding the oldest makes 1464, the next 1224.
    ['the one touched longest ago folds first, then the next', windows([1, 2, 3]), 1300, {fold: [1, 2], hidden: []}],
    ['the oldest touched is the one to fold, whatever its place', windows([3, 1, 2]), 1500, {fold: [2], hidden: []}],
    ['one already folded stays, and counts as a bar', windows([1, 2, 3], [1]), 1500, {fold: [], hidden: []}],
    // Three bars and a window are 1556; hiding the oldest makes 1224 plus the chip's 76.
    ['once even the bars don\'t fit, the oldest go into the chip', windows([1, 2, 3, 4]), 1300, {fold: [1, 2, 3], hidden: [1]}],
    ['the window touched last always stays as it is', windows([1, 2]), 400, {fold: [1], hidden: [1]}],
    ['one window wider than the room only narrows', windows([1]), 400, {fold: [], hidden: []}],
    // Beside Alfred's window: a folded window touched last goes into the chip, the oldest first.
    ['beside Alfred, a folded one touched last that doesn\'t fit goes into the chip', windows([1], [1]), 196, {fold: [], hidden: [1]}, true],
    ['beside Alfred, two folded that don\'t fit go in oldest first', windows([2, 1], [1, 2]), 196, {fold: [], hidden: [2, 1]}, true],
    ['beside Alfred, a folded one that fits stays', windows([1], [1]), 320, {fold: [], hidden: []}, true],
    ['beside Alfred, an open one touched last still stays as it is', windows([1]), 196, {fold: [], hidden: []}, true],
    ['away from Alfred, a folded one touched last stays', windows([1], [1]), 196, {fold: [], hidden: []}],
  ])('%s', (_, slots, room, expected, beside = false) => {
    expect(arrangeWindows(slots, room, beside)).toEqual(expected);
  });

  test('they line up leftward in the order they popped out, a hidden one taking no room, the chip after the last shown', () => {
    const {at, end} = placeWindows([{key: 1, minimized: true}, {key: 2, minimized: true}, {key: 3, minimized: false}], [1], 1300);
    expect([...at]).toEqual([[1, {right: 0, width: 320}], [2, {right: 0, width: 320}], [3, {right: 332, width: 560}]]);
    expect(end).toBe(904);
  });

  test.each([
    ['alone, its own width', 1400, false, 560],
    ['alone in a row narrower than that, the row', 400, false, 400],
    ['beside composer windows in a wide row, its own width', 1400, true, 560],
    ['beside them, as wide as leaves a composer window its toolbar', 800, true, 388],
    ['beside them in a narrow row, no narrower than 320', 732, true, 320],
    ['minimized, a title bar as wide as a composer window\'s', 1400, false, 320, true],
    ['minimized beside composer windows, the same bar', 732, true, 320, true],
    ['minimized in a row narrower than the bar, the row', 300, false, 300, true],
  ])('Alfred\'s window: %s', (_, room, beside, width, minimized = false) => {
    expect(alfredWindowWidth(room, beside, minimized)).toBe(width);
  });

  test('Alfred\'s window keeps the row\'s right end: the windows start left of what it reserves', () => {
    const {at, end} = placeWindows([{key: 1, minimized: false}, {key: 2, minimized: true}], [], 848, 452);
    expect([...at]).toEqual([[1, {right: 452, width: 560}], [2, {right: 1024, width: 320}]]);
    expect(end).toBe(1356);
  });
});

describe('help me write\'s versions', () => {
  // A body of one line, by its words ('' is the empty body).
  const b = (text: string) => (text ? [{type: 'paragraph' as const, runs: [{text, marks: [], href: null}]}] : []);
  const v = (texts: string[], at: number): Versions => ({versions: texts.map(b), at});

  test.each([
    ['the first draft keeps the empty body before it', NO_VERSIONS, '', 'A', v(['', 'A'], 1)],
    ['a second draft over the shown version adds only the new one', v(['', 'A'], 1), 'A', 'B', v(['', 'A', 'B'], 2)],
    ['typing before a draft keeps the typed body as a version', v(['', 'A'], 1), 'A typed', 'B', v(['', 'A', 'A typed', 'B'], 3)],
    ['a draft after an undo drops what redo had', v(['', 'A', 'B'], 1), 'A', 'C', v(['', 'A', 'C'], 2)],
  ])('recording: %s', (_name, state, before, after, expected) => {
    expect(recordVersion(state, b(before), b(after))).toEqual(expected);
  });

  test('the oldest versions go past the limit', () => {
    expect(recordVersion(v(['1', '2', '3'], 2), b('3'), b('4'), 3)).toEqual(v(['2', '3', '4'], 2));
  });

  test.each([
    ['nothing to undo before any draft', NO_VERSIONS, '', null],
    ['undo goes back a version', v(['', 'A', 'B'], 2), 'B', {state: v(['', 'A', 'B'], 1), body: b('A')}],
    ['at the first version, nothing more', v(['', 'A'], 0), '', null],
    ['typing since is kept, so undo shows the version it was typed over', v(['', 'A'], 1), 'A typed', {state: v(['', 'A', 'A typed'], 1), body: b('A')}],
    ['typing over the first version can still be undone back to it', v(['', 'A'], 0), 'typed', {state: v(['', 'typed'], 0), body: b('')}],
  ])('undo: %s', (_name, state, current, expected) => {
    expect(undoVersion(state, b(current))).toEqual(expected);
    expect(canUndo(state, b(current))).toBe(expected !== null);
  });

  test.each([
    ['redo after an undo', v(['', 'A', 'B'], 1), 'A', {state: v(['', 'A', 'B'], 2), body: b('B')}],
    ['nothing past the newest', v(['', 'A'], 1), 'A', null],
    ['typing since drops redo', v(['', 'A', 'B'], 1), 'A typed', null],
  ])('redo: %s', (_name, state, current, expected) => {
    expect(redoVersion(state, b(current))).toEqual(expected);
    expect(canRedo(state, b(current))).toBe(expected !== null);
  });

  test.each([
    ['an empty body asks what to write', '', NO_VERSIONS, 'Describe your message'],
    ['a body with text asks what to change', 'Hi Sam,', NO_VERSIONS, 'Describe your change'],
    ['a body help me write wrote asks for a follow-up', 'B', v(['A', 'B'], 1), 'Describe your follow-up changes'],
    ['typed in since, it still does', 'B typed', v(['A', 'B'], 1), 'Describe your follow-up changes'],
    ['a saved draft opened with its versions does too', 'C', v(['A', 'B', 'C'], 2), 'Describe your follow-up changes'],
    ['undone back to the user\'s own words, it asks what to change', 'A', v(['A', 'B'], 0), 'Describe your change'],
    ['undone back to nothing, it asks what to write', '', v(['', 'B'], 0), 'Describe your message'],
    ['a written body emptied asks what to write', '', v(['A', 'B'], 1), 'Describe your message'],
  ])('the line: %s', (_name, body, state, words) => {
    expect(writePlaceholder(b(body), state)).toBe(words);
  });
});

describe('what was typed before the server answered, put into the draft it answered', () => {
  const draft = {to: [SAM], cc: [], bcc: [], body: []};
  const hello = [{type: 'paragraph' as const, runs: [{text: 'Hello', marks: [], href: null}]}];
  const left = [{type: 'paragraph' as const, runs: [{text: 'Left earlier', marks: [], href: null}]}];
  test.each<[string, Parameters<typeof fillAround>[0], Parameters<typeof fillAround>[1], ReturnType<typeof fillAround>]>([
    ['nothing typed asks nothing', draft, {}, {}],
    ['words in a new draft are its body', draft, {body: hello}, {body: hello}],
    ['words typed on a draft left with words go after them', {...draft, body: left}, {body: hello}, {body: [...left, ...hello]}],
    ['a recipient typed joins the server\'s', draft, {to: [JUNE]}, {to: [SAM, JUNE]}],
    ['a recipient the server already has is there once', draft, {to: [SAM, JUNE]}, {to: [SAM, JUNE]}],
    ['a subject typed is the subject', draft, {subject: 'Lunch'}, {subject: 'Lunch'}],
    ['words typed and taken back on a draft with words change nothing', {...draft, body: left}, {body: [{type: 'paragraph' as const, runs: []}]}, {}],
  ])('%s', (_, answered, typed, saved) => {
    expect(fillAround(answered, typed)).toEqual(saved);
  });
});

describe('Send asks first about an empty subject or an attachment the text mentions', () => {
  const SUBJECT = 'Send without a subject?';
  const FILE = 'Send without an attachment?';
  const BOTH = 'Send without a subject or an attachment?';
  test.each([
    ['an empty subject', '', 'Hi', false, SUBJECT],
    ['a subject of spaces', '   ', 'Hi', false, SUBJECT],
    ['a reply\'s subject with nothing written', 'Re: Lease', '', false, null],
    ['"see attached" with nothing attached', 'Lease', 'see attached', false, FILE],
    ['"Attachment below" with nothing attached', 'Lease', 'Attachment below', false, FILE],
    ['"attaching it" with nothing attached', 'Lease', 'I\'m attaching it now', false, FILE],
    ['"see attached" with a file, an upload or a forward\'s kept original', 'Lease', 'see attached', true, null],
    ['"reattach", not at a word\'s start', 'Lease', 'I\'ll reattach it', false, null],
    ['both', '', 'see attached', false, BOTH],
  ])('%s', (_name, subject, text, attached, line) => {
    expect(sendWarning({subject, text, attached})?.line ?? null).toBe(line);
  });
  test.each<[string, {subject: string; body: boolean}, string | null]>([
    ['an empty body', {subject: 'Lease', body: true}, 'Send without a message?'],
    ['an empty subject and body', {subject: '', body: true}, 'Send without a subject or a message?'],
    ['a body that doesn\'t count as empty', {subject: 'Lease', body: false}, null],
  ])('%s', (_name, {subject, body}, line) => {
    const asks = sendWarning({subject, text: '', attached: false, body});
    expect(asks?.line ?? null).toBe(line);
    expect(asks?.body ?? false).toBe(body);
  });
  test('it says which parts are missing', () => {
    expect(sendWarning({subject: '', text: 'see attached', attached: false})).toEqual({line: BOTH, subject: true, body: false, attachment: true, elsewhere: false});
    expect(sendWarning({subject: 'Lease', text: 'see attached', attached: false})).toMatchObject({subject: false, attachment: true});
  });
});

describe('The line under From names who is only in another account\'s mail', () => {
  const [PERSONAL_ID, SCHOOL_ID] = [2, 3];
  const LABELS: Record<number, string> = {1: 'Work', 2: 'Personal', 3: 'School'};
  const person = (name: string | null, address: string): Recipient => ({name, address});
  const MAYA = person('Maya Chen', 'maya@x.org');
  const LEO = person('Leo', 'leo@x.org');
  const KIM = person(null, 'kim@x.org');
  const ANA = person('Ana', 'ana@x.org');
  const in_ = (recipient: Recipient, ...accounts: number[]) => ({address: recipient.address, accounts: accounts.map(account_id => ({account_id, address: `me${account_id}@x.example`}))});
  test.each<[string, Parameters<typeof elsewhereLine>[0], Recipient[], string | null, ElsewhereLine['switchTo']]>([
    ['one person, by their chip\'s name', [in_(MAYA, PERSONAL_ID)], [MAYA], 'Maya Chen is in your Personal mail', {account_id: PERSONAL_ID, address: 'me2@x.example'}],
    ['one person with no name, by address', [in_(KIM, PERSONAL_ID)], [KIM], 'kim@x.org is in your Personal mail', {account_id: PERSONAL_ID, address: 'me2@x.example'}],
    ['two people, one account', [in_(MAYA, PERSONAL_ID), in_(LEO, PERSONAL_ID)], [MAYA, LEO], 'Maya Chen and Leo are in your Personal mail', {account_id: PERSONAL_ID, address: 'me2@x.example'}],
    ['three people name all three', [in_(MAYA, 2), in_(LEO, 2), in_(KIM, 2)], [MAYA, LEO, KIM], 'Maya Chen, Leo and kim@x.org are in your Personal mail', {account_id: 2, address: 'me2@x.example'}],
    ['four or more name two and count the rest', [in_(MAYA, 2), in_(LEO, 2), in_(KIM, 2), in_(ANA, 2)], [MAYA, LEO, KIM, ANA], 'Maya Chen, Leo and 2 others are in your Personal mail', {account_id: 2, address: 'me2@x.example'}],
    ['different accounts each name theirs, with no Switch', [in_(MAYA, PERSONAL_ID), in_(LEO, SCHOOL_ID), in_(KIM, PERSONAL_ID)], [MAYA, LEO, KIM], 'Maya Chen and kim@x.org are in your Personal mail, Leo in your School mail', null],
    ['an account that knows them all switches, though one is in another too', [in_(MAYA, PERSONAL_ID, SCHOOL_ID), in_(LEO, SCHOOL_ID)], [MAYA, LEO], 'Maya Chen and Leo are in your School mail', {account_id: SCHOOL_ID, address: 'me3@x.example'}],
    ['someone taken off goes from the line at once', [in_(MAYA, PERSONAL_ID), in_(LEO, SCHOOL_ID)], [LEO], 'Leo is in your School mail', {account_id: SCHOOL_ID, address: 'me3@x.example'}],
    ['no one left, no line', [in_(MAYA, PERSONAL_ID)], [LEO], null, null],
  ])('%s', (_name, people, recipients, words, switchTo) => {
    const line = elsewhereLine(people, recipients);
    expect(line && elsewhereWords(line, id => LABELS[id]!)).toBe(words);
    expect(line?.switchTo ?? null).toEqual(switchTo);
  });

  test.each([[1, 'Maya'], [2, 'Maya and Leo'], [3, 'Maya, Leo and Kim'], [4, 'Maya, Leo and 2 others'], [5, 'Maya, Leo and 3 others']])('%i names in words', (count, words) => {
    expect(namesInWords(['Maya', 'Leo', 'Kim', 'Ana', 'Bo'].slice(0, count))).toBe(words);
  });

  test('Send asks first while it shows, and its tip names each ask', () => {
    const elsewhere = {from: 'Work', words: 'Maya Chen is in your Personal mail'};
    expect(sendWarning({subject: 'Lunch', text: 'Hi', attached: false, elsewhere})).toEqual({
      line: 'Send from Work? Maya Chen is in your Personal mail.', subject: false, body: false, attachment: false, elsewhere: true,
    });
    expect(sendWarning({subject: '', text: 'Hi', attached: false, elsewhere})?.line).toBe('Send without a subject? Send from Work? Maya Chen is in your Personal mail.');
    expect(sendWarning({subject: 'Lunch', text: 'Hi', attached: false, elsewhere: null})).toBeNull();
  });
});
