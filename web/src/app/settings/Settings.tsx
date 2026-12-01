// Settings (boards 17, 18a, 18b, 30a, 30b, 39a): a 1040 × 720 modal over the page,
// the scrim behind, not in the address bar. The 220 px nav holds the pages in three groups with a gap
// between them (Accounts · Mail, Calendar, Tasks, Places, News, Jobs · Notifications, AI, Appearance, Security).
// Accounts is marked while a source needs sign-in and News while a feed fails, and Sign out is at its
// foot, asking there (SignOut.tsx). ↑ ↓ in the nav change page. Esc closes the topmost thing (a menu first, then Settings). Keys
// inside never reach the page under it, and focus goes back where it was. Opening it loads every
// page's answers, so a page switched to shows at once. Until a group's answers come it draws skeleton
// rows, never a default as a fact.
import type {AccountOut, NewsSourcesOut} from '@setpoint/shared';
import {useEffect, useRef} from 'react';
import type {JSX, KeyboardEvent} from 'react';
import {prefetch, useResource} from '../../api/client.ts';
import {CALENDARS_PATH, SETTINGS_PATH, TODOIST_PROJECTS_PATH} from '../../api/items.ts';
import {ACCOUNTS_PATH} from '../../api/mail.ts';
import {NEWS_SOURCES_PATH} from '../../api/news.ts';
import {AFTER_RULES_PATH, AI_PATH, NOTIFY_STATUS_PATH, RULES_PATH, SECRETS_PATH, SECURITY_PATH, SOURCES_PATH, TRUSTED_PATH} from '../../api/settings.ts';
import {feedFailing} from '../../logic/news.ts';
import {JOBS_SETTINGS_PATHS, JobsSettingsPage} from '../jobs/index.ts';
import {SETTINGS_NAV} from '../../logic/settings.ts';
import {SETTINGS_GROUPS, SETTINGS_PAGES} from '../../logic/route.ts';
import type {SettingsPage} from '../../logic/route.ts';
import {useFocusReturn} from '../../ui/focusReturn.ts';
import {Icon} from '../../ui/Icon.tsx';
import {AccountsPage} from './Accounts.tsx';
import {AiPage} from './Ai.tsx';
import {AlfredSettingsPage} from './Alfred.tsx';
import {AppearancePage} from './Appearance.tsx';
import {CalendarPage} from './Calendar.tsx';
import {MailPage} from './Mail.tsx';
import {NewsSettingsPage} from './News.tsx';
import {NotificationsPage} from './Notifications.tsx';
import {PlacesPage} from './Places.tsx';
import {SecurityPage} from './Security.tsx';
import {SignOut} from './SignOut.tsx';
import {TasksPage} from './Tasks.tsx';
import {closeSettings, openSettings, useSettingsPage} from './store.ts';
import './settings.css';

// Every page's answers, loaded as Settings opens so a page switched to shows at once.
const PAGE_PATHS = [
  ACCOUNTS_PATH, SOURCES_PATH, CALENDARS_PATH, TODOIST_PROJECTS_PATH, SETTINGS_PATH, RULES_PATH, AFTER_RULES_PATH, TRUSTED_PATH, NOTIFY_STATUS_PATH,
  SECRETS_PATH, AI_PATH, SECURITY_PATH, NEWS_SOURCES_PATH, ...JOBS_SETTINGS_PATHS,
];
// After the page opened at has asked for its own, so they come first.
const PREFETCH_AFTER_MS = 250;

const PAGES: Record<SettingsPage, () => JSX.Element> = {
  accounts: AccountsPage, calendar: CalendarPage, tasks: TasksPage, places: PlacesPage, notifications: NotificationsPage,
  mail: MailPage, news: NewsSettingsPage, jobs: JobsSettingsPage, alfred: AlfredSettingsPage, ai: AiPage, appearance: AppearancePage, security: SecurityPage,
};

export function Settings() {
  const page = useSettingsPage();
  // It rises in over 260 ms (settings.css) and closes at once.
  return page && <Open page={page} />;
}

function Open({page}: {page: SettingsPage}) {
  const modal = useRef<HTMLDivElement>(null);
  const {data: accounts} = useResource<AccountOut[]>(ACCOUNTS_PATH);
  const reconnect = accounts?.some(account => account.health.state === 'needs_reconnect') ?? false;
  const {data: newsSources} = useResource<NewsSourcesOut>(NEWS_SOURCES_PATH);
  const failing = feedFailing(newsSources);

  // Focus goes back where it was as it closes.
  useFocusReturn();
  useEffect(() => {
    const timer = window.setTimeout(() => PAGE_PATHS.forEach(prefetch), PREFETCH_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    // Opened asking (⌘K's Sign out), the question has it.
    (modal.current?.querySelector<HTMLElement>('.sign-out-ask') ?? modal.current?.querySelector<HTMLElement>('.set-nav .nav.on'))?.focus();
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    // ⌘K and ⌘, still work from here. Nothing else reaches the page underneath (the browser's own
    // keys, copy and paste among them, still do what they do).
    if ((event.metaKey || event.ctrlKey) && ['k', ','].includes(event.key.toLowerCase())) return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      closeSettings();
    }
  }

  function onNavKey(event: KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const at = SETTINGS_PAGES.indexOf(page);
    const next = SETTINGS_PAGES[(at + (event.key === 'ArrowDown' ? 1 : -1) + SETTINGS_PAGES.length) % SETTINGS_PAGES.length]!;
    openSettings(next);
    requestAnimationFrame(() => modal.current?.querySelector<HTMLElement>('.set-nav .nav.on')?.focus());
  }

  const Body = PAGES[page];
  return (
    <>
      <div className="settings-scrim" onPointerDown={closeSettings} />
      <div className="settings" ref={modal} role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1} onKeyDown={onKeyDown}>
        <nav data-theme="night" className="set-nav" aria-label="Settings pages" onKeyDown={onNavKey}>
          <div className="set-navtitle">Settings</div>
          {SETTINGS_GROUPS.flatMap((group, at) => group.map((name, index) => (
            <button key={name} type="button" className={['nav', name === page && 'on', at > 0 && index === 0 && 'gap'].filter(Boolean).join(' ')} aria-current={name === page ? 'page' : undefined} onClick={() => openSettings(name)}>
              <Icon name={SETTINGS_NAV[name].icon} alfred={name === 'alfred'} />
              <span className="grow">{SETTINGS_NAV[name].label}</span>
              {name === 'accounts' && reconnect && <span className="warn" role="img" aria-label="An account needs sign-in" data-tip="An account needs sign-in"><Icon name="sync_problem" size={16} /></span>}
              {name === 'news' && failing && <span className="warn" role="img" aria-label="A feed is failing" data-tip="A feed is failing"><Icon name="warning" size={16} /></span>}
            </button>
          )))}
          <SignOut />
        </nav>
        <Body />
      </div>
    </>
  );
}
