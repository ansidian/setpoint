// What a live event refreshes (only what an event names), as paths of the API resources on screen.
// A `mail` event names emails and accounts (one naming only a draft, a save, refreshes Drafts and that draft,
// and the cards in Alfred's answers showing a draft he wrote). The Inbox and All lists, the counts and triage's health
// (its Unsorted count) show them, and an open email refreshes only when it's named. So does an open
// conversation whose own summary was written or failed: the event names its emails as `conversations`,
// and the reader holds it under whichever one it was opened at. An `items` event
// refreshes the item ranges, and Alfred's check-ins (a task's tick holds one asked for "only if it's
// not done"). When it names a calendar, it also refreshes the calendars and Todoist's
// projects (their colours). A `health` event refreshes the accounts and sources. A `news` event
// refreshes News's lists (All with its recap, a section) when it names stories or sections, since a
// story's row lives in them. The page holds their order and draws only the rows' dots, sources and
// summaries in place, keeping the rest behind its pill (logic/news.ts). An open story refreshes only
// when it's named, Settings › News only when sources are, and an article never. Every `news` event
// refreshes sorting's state and Show headlines. One naming nothing says sorting's state changed
// (down, back, the first run done). One naming sources brought articles to wait, and one naming
// stories sorted some.
import type {LiveEvent} from '@setpoint/shared';

/**
 * The keys refused while Setpoint is offline, those that change something: E, C, D, Delete and
 * Backspace, ⇧I and ⌘Z. Reading keys go through: J, K, Enter, Esc, /, 1, 2, 3, the arrows, U, O, M,
 * W, T and N. So do H (Done), P (Pin) and ⇧U (Mark unread or read), whose changes are kept and sent
 * once Setpoint is back (api/queue.ts).
 */
export function offlineRefuses(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>): boolean {
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (event.metaKey || event.ctrlKey) return key === 'z';
  if (event.altKey) return false;
  if (event.shiftKey) return key === 'i';
  return ['e', 'c', 'd', 'Delete', 'Backspace'].includes(key);
}

// The agenda rail's USPS mail rides on `mail` too: a digest's scans come as an email does.
const MAIL_LISTS = ['/mail/inbox', '/mail/counts', '/mail/all', '/mail/sent', '/mail/snoozed', '/mail/triage', '/mail/day', '/mail/mailpieces'];

export function pathsForEvent(event: LiveEvent, mounted: readonly string[]): string[] {
  const under = (prefix: string) => (path: string) => path === prefix || path.startsWith(`${prefix}?`) || path.startsWith(`${prefix}/`);
  switch (event.type) {
    case 'mail': {
      // A draft's start, send, failure or discard names it and its email: Drafts and the draft refresh
      // with the lists, whose rows carry the draft mark. A save names the draft only, as does any change
      // to a new message's draft, which no row shows: the lists stay, so typing and the next C aren't
      // kept waiting behind them.
      const named = new Set([
        ...event.messages.map(id => `/mail/messages/${id}`), ...(event.drafts ?? []).map(id => `/mail/drafts/${id}`),
        ...(event.conversations ?? []).map(id => `/mail/conversations/${id}`),
      ]);
      const draftOnly = !!event.drafts?.length && !event.messages.length && !event.commands.length;
      // A card in Alfred's answer showing a draft he wrote reads it as Drafts has it now: any draft's change refreshes them.
      const draftCard = (path: string) => !!event.drafts?.length && /^\/alfred\/turns\/\d+\/drafts\/\d+$/.test(path);
      // What Alfred did to a conversation himself: a later change ends its Undo, and a read command settling lets it.
      const mailAction = (path: string) => !draftOnly && /^\/alfred\/actions\/\d+$/.test(path);
      return mounted.filter(path => (!draftOnly && MAIL_LISTS.some(prefix => under(prefix)(path))) || named.has(path) || (path === '/mail/drafts' && !!event.drafts?.length) || draftCard(path) || mailAction(path));
    }
    // A task ticked or unticked puts an "only if it's not done" check-in on hold or back, so Alfred's
    // check-ins, his chats' rows and his answers' check-in cards read it again.
    case 'items':
      return mounted.filter(path => under('/items')(path) || (event.calendars.length > 0 && (under('/calendars')(path) || under('/todoist/projects')(path)))
        || (!!event.sets && under('/calendar-sets')(path))
        || path === '/alfred/check-ins' || (under('/alfred/chats')(path) && !path.startsWith('/alfred/chats/')) || /^\/alfred\/turns\/\d+\/check-ins\/\d+$/.test(path)
        // What Alfred did himself, its command and Undo as they settle.
        || (event.commands.length > 0 && /^\/alfred\/actions\/\d+$/.test(path)));
    case 'health':
      return mounted.filter(path => under('/accounts')(path) || under('/sources')(path));
    case 'news': {
      const lists = event.stories.length > 0 || event.sections.length > 0 || event.sources.length > 0;
      const named = new Set(event.stories.map(id => `/news/stories/${id}`));
      return mounted.filter(path => (lists && (path === '/news' || under('/news/sections')(path)))
        || named.has(path) || (event.sources.length > 0 && path === '/news/sources') || path === '/news/status' || path === '/news/unsorted' || path === '/news/day');
    }
    // Jobs: its page and detail.
    case 'jobs':
      // And a Jobs fix Alfred applied, whose Undo a later change ends.
      return mounted.filter(path => under('/jobs')(path) || /^\/alfred\/actions\/\d+$/.test(path));
    // Alfred: his page's lists and the chats open.
    case 'alfred':
      return mounted.filter(under('/alfred'));
  }
}
