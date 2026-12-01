// Setpoint's pages, kept in the address bar so a reload, a link or a notification lands in the
// same place. The paths agree with `deepLinkPath` in @setpoint/shared (the server builds
// notifications' links from it): /inbox/12 opens an email, /calendar/item/3 an item, /calendar/2026-10-07 a
// day, /settings/accounts a Settings page. An Inbox view other than All rides in the query
// (?view=unread). The account filter's old ?account=2 is the plain Inbox.
// Sent: /sent, /sent/12 with an email open, and its account in the query (/sent?account=2).
// Drafts: /drafts, and /drafts/4 with draft 4 open in the pane.
// Snoozed: /snoozed, and /snoozed/12 with that snoozed email open.
// Scheduled: /scheduled, and /scheduled/4 with draft 4, scheduled to send, open to read.
// /calendar/new?kind=event opens the editor on a new item. &message=12 pre-fills it from that email's
// proposal (the proposal card's More options). /calendar/item/3/edit opens the editor on item 3 (the
// Today block's card's Edit). The week view rides in the query on every calendar address
// (?view=week). Month is the address without it.
// /calendar/new?kind=event&upcoming=4 opens it on News's Upcoming keynote 4 (its Add to calendar).
// News: /news is All, /news/local a section. /story/18 after either opens a story in the pane, and
// /article/2 after that one of its sources. Catch up's old address, /news/missed, is All, where the
// recap is.
// Jobs (after News): /jobs is the page, /jobs/12 with application 12 open in its detail. From mail,
// /jobs/12/posting arrives with its full posting unfolded, and /jobs?q=contoso searched. From
// Settings › Jobs's Show, /jobs/from-history arrives with From history unfolded.
// Alfred (after Jobs): /alfred is Chats, /alfred/12 with chat 12 open, /alfred/archived Archived (and
// /alfred/archived/12), /alfred/check-ins Check-ins, and /alfred/check-ins/4 with check-in 4's editor.
import {ITEM_KINDS, NEWS_SECTIONS} from '@setpoint/shared';
import type {ItemKind, NewsSection} from '@setpoint/shared';

/** Settings' nav in its three groups, in the sidebar's order. ↑ ↓ walk them as one list. */
export const SETTINGS_GROUPS = [['accounts'], ['mail', 'calendar', 'tasks', 'places', 'news', 'jobs', 'alfred'], ['notifications', 'ai', 'appearance', 'security']] as const;
export const SETTINGS_PAGES = SETTINGS_GROUPS.flat();
export type SettingsPage = (typeof SETTINGS_PAGES)[number];

export type Compose = {kind: ItemKind; message: number | null; upcoming?: number};
/** The Inbox's views: All, then Unread, Attention, FYI and Noise. */
export const INBOX_VIEWS = ['all', 'unread', 'attention', 'fyi', 'noise'] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];

/** Alfred's page: its two sections. */
export type AlfredSection = 'chats' | 'check-ins';

/** News's list: All or a section. */
export type NewsView = 'all' | NewsSection;
/** Calendar's view. A route asking for none keeps the one showing (router.ts). */
export type CalendarMode = 'month' | 'week';

export type Route =
  | {page: 'inbox'; open: number | null; view?: InboxView}
  | {page: 'sent'; open: number | null; account?: number}
  | {page: 'drafts'; open: number | null}
  | {page: 'snoozed'; open: number | null}
  | {page: 'scheduled'; open: number | null}
  | {page: 'calendar'; date: string | null; item: number | null; at: string | null; compose?: Compose; edit?: true; view?: CalendarMode}
  | {page: 'settings'; section: SettingsPage | null}
  | {page: 'news'; view: NewsView; story: number | null; article: number | null}
  | {page: 'jobs'; open: number | null; posting?: true; q?: string; history?: true}
  | {page: 'alfred'; section: AlfredSection; open: number | null; archived?: true};

const positive = (value: string | null | undefined) => (value && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : null);

export function parseRoute(pathname: string, search = ''): Route {
  const [first, second, third, fourth] = pathname.split('/').filter(Boolean).map(part => decodeURIComponent(part));
  const query = new URLSearchParams(search);
  if (first === 'calendar') {
    const view = query.get('view') === 'week' ? {view: 'week'} as const : {};
    if (second === 'new') {
      const kind = (ITEM_KINDS as readonly string[]).includes(query.get('kind') ?? '') ? query.get('kind') as ItemKind : 'event';
      const upcoming = positive(query.get('upcoming'));
      return {page: 'calendar', date: null, item: null, at: null, compose: {kind, message: positive(query.get('message')), ...(upcoming ? {upcoming} : {})}, ...view};
    }
    if (second === 'item' && positive(third)) {
      return {page: 'calendar', date: null, item: positive(third), at: query.get('at'), ...(fourth === 'edit' ? {edit: true} as const : {}), ...view};
    }
    return {page: 'calendar', date: second && /^\d{4}-\d{2}-\d{2}$/.test(second) ? second : null, item: null, at: null, ...view};
  }
  if (first === 'news') {
    const parts = pathname.split('/').filter(Boolean).slice(1);
    if (parts[0] === 'missed') parts.shift();
    const view: NewsView = (NEWS_SECTIONS as readonly string[]).includes(parts[0] ?? '') ? parts.shift() as NewsView : 'all';
    const story = parts[0] === 'story' ? positive(parts[1]) : null;
    const article = story && parts[2] === 'article' ? positive(parts[3]) : null;
    return {page: 'news', view, story, article};
  }
  if (first === 'jobs') {
    const open = positive(second);
    const q = query.get('q')?.trim();
    if (second === 'from-history') return {page: 'jobs', open: null, history: true};
    return {page: 'jobs', open, ...(open && third === 'posting' ? {posting: true} as const : {}), ...(q ? {q} : {})};
  }
  if (first === 'alfred') {
    if (second === 'check-ins') return {page: 'alfred', section: 'check-ins', open: positive(third)};
    if (second === 'archived') return {page: 'alfred', section: 'chats', open: positive(third), archived: true};
    return {page: 'alfred', section: 'chats', open: positive(second)};
  }
  if (first === 'sent') {
    const account = positive(query.get('account'));
    return {page: 'sent', open: positive(second), ...(account ? {account} : {})};
  }
  if (first === 'drafts') return {page: 'drafts', open: positive(second)};
  if (first === 'snoozed') return {page: 'snoozed', open: positive(second)};
  if (first === 'scheduled') return {page: 'scheduled', open: positive(second)};
  if (first === 'settings') {
    return {page: 'settings', section: (SETTINGS_PAGES as readonly string[]).includes(second ?? '') ? second as SettingsPage : null};
  }
  const asked = query.get('view');
  const view = asked !== 'all' && (INBOX_VIEWS as readonly string[]).includes(asked ?? '') ? {view: asked as InboxView} : {};
  // All's old address (/inbox/all/12) from before the Inbox was one list lands there too.
  if (first === 'inbox' && second === 'all') return {page: 'inbox', open: positive(third), ...view};
  return {page: 'inbox', open: first === 'inbox' ? positive(second) : null, ...view};
}

export function routePath(route: Route): string {
  switch (route.page) {
    case 'inbox': {
      return `/inbox${route.open ? `/${route.open}` : ''}${route.view && route.view !== 'all' ? `?view=${route.view}` : ''}`;
    }
    case 'sent':
      return `/sent${route.open ? `/${route.open}` : ''}${route.account ? `?account=${route.account}` : ''}`;
    case 'drafts':
      return `/drafts${route.open ? `/${route.open}` : ''}`;
    case 'snoozed':
      return `/snoozed${route.open ? `/${route.open}` : ''}`;
    case 'scheduled':
      return `/scheduled${route.open ? `/${route.open}` : ''}`;
    case 'calendar': {
      const week = route.view === 'week' ? 'view=week' : null;
      const query = (...parts: (string | null)[]) => (parts.some(Boolean) ? `?${parts.filter(Boolean).join('&')}` : '');
      if (route.compose) {
        const {kind, message, upcoming} = route.compose;
        return `/calendar/new${query(`kind=${kind}`, message ? `message=${message}` : null, upcoming ? `upcoming=${upcoming}` : null, week)}`;
      }
      if (route.item) return `/calendar/item/${route.item}${route.edit ? '/edit' : ''}${query(route.at ? `at=${encodeURIComponent(route.at)}` : null, week)}`;
      return `${route.date ? `/calendar/${route.date}` : '/calendar'}${query(week)}`;
    }
    case 'settings':
      return route.section ? `/settings/${route.section}` : '/settings';
    case 'jobs':
      if (route.history && !route.open) return '/jobs/from-history';
      return `/jobs${route.open ? `/${route.open}${route.posting ? '/posting' : ''}` : ''}${route.q?.trim() ? `?q=${encodeURIComponent(route.q.trim())}` : ''}`;
    case 'alfred': {
      const open = route.open ? `/${route.open}` : '';
      if (route.section === 'check-ins') return `/alfred/check-ins${open}`;
      return `/alfred${route.archived ? '/archived' : ''}${open}`;
    }
    case 'news':
      return `/news${route.view === 'all' ? '' : `/${route.view}`}${route.story ? `/story/${route.story}${route.article ? `/article/${route.article}` : ''}` : ''}`;
  }
}
