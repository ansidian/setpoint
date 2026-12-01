// Alfred's window: the chats open as tabs (search/alfred.ts), at the right end of the composer
// windows' row over any desktop page, while no place on screen shows the selected tab inline. Its
// title bar is drawn as a composer window's: Alfred's mark, which folds the window to its bar and
// back as the bar's own empty part does, then the tabs, each named by its chat and closed by its ×
// (or a middle click), and + for New chat, then All chats, his page on the selected chat, and × to
// put the window away on this device, its tabs left open, until a tab is chosen here
// (search/alfred.ts). Folded, the tabs have no ×, so reaching to open the window can't close one. A
// tab shows Alfred's mark twinkling while it's answering, and the unread dot when an answer landed
// while another was selected. The tabs shrink to fit the bar, down to a few words each, then the strip
// scrolls, keeping the selected tab in sight. A tab clicked gives its field the keys. They're a tab
// list: ← and → move between them, Home and End go to the first and the last, the focus staying on
// the tabs.
//
// Under the bar, the selected tab is the Answer card: a follow-up continues it, an email's row opens
// it in the Inbox's reader, and an item's row opens its detail card beside the window. Beside a
// composer window on a narrow desktop, the window narrows so the composer keeps its toolbar whole.
// Esc in the window closes the selected tab; elsewhere it leaves the window alone, as with composer
// windows.
import {useLayoutEffect, useRef, useState} from 'react';
import type {KeyboardEvent} from 'react';
import {timeZone} from '../../api/auth.ts';
import {openMessage} from '../../api/mail.ts';
import {alfredWindowWidth} from '../../logic/composer.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useComposers} from '../compose/composer.ts';
import {useAccounts} from '../accounts.ts';
import {useNow} from '../clock.ts';
import {navigate, useRoute} from '../router.ts';
import {toastFailure} from '../toast.ts';
import {alfredOf, closeTab, hideAlfredWindow, newTab, scopedEmail, selectTab, toggleAlfredMinimized, useAlfredMinimized, useAlfredTabs, useAlfredThread, useAlfredWindowed, useSelectedTab} from './alfred.ts';
import {AnswerCard} from './AnswerCard.tsx';
import {goToAlfred} from '../alfred/chats.ts';
import './search.css';

export function AlfredWindow() {
  const thread = useAlfredThread();
  const windowed = useAlfredWindowed();
  const minimized = useAlfredMinimized();
  const route = useRoute();
  const now = useNow(null);
  const {byId: accounts} = useAccounts();
  // Beside composer windows on a narrow row, it narrows for them (logic/composer.ts › alfredWindowWidth).
  const beside = useComposers().some(one => one.floating);
  const row = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  const shown = thread !== null && windowed;
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const measure = () => setRoom(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [shown]);
  if (!thread || !windowed) return null;
  const alfred = alfredOf(thread);
  const close = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.stopPropagation();
    alfred.close();
  };
  return (
    <div ref={row} className="cmp-windows alf-windows">
      <section className={minimized ? 'alf-window min' : 'alf-window'} aria-label="Alfred's window" onKeyDown={close}
        style={room ? {width: alfredWindowWidth(room, beside, minimized)} : {visibility: 'hidden'}}>
        <TitleBar minimized={minimized} />
        {/* Each tab its own card, so a field's words and a card's folds stay with their tab. */}
        <AnswerCard key={thread.key} alfred={alfred} scoped={scopedEmail(thread.origin) !== null} openId={route.page === 'inbox' ? route.open : null} accounts={accounts} now={now} timeZone={timeZone()}
          windowed focusField={!thread.turns.length && thread.waiting === null && !thread.restoring} onOpen={id => {
            navigate({page: 'inbox', open: id});
            void openMessage(id).catch(toastFailure('Failed to mark read'));
          }} />
      </section>
    </div>
  );
}

function TitleBar({minimized}: {minimized: boolean}) {
  const tabs = useAlfredTabs();
  const selected = useSelectedTab();
  const strip = useRef<HTMLDivElement>(null);
  // The selected tab stays in sight as the strip scrolls.
  useLayoutEffect(() => {
    strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.closest('.alf-tab')?.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
  }, [selected, tabs.length]);
  const choose = (key: string) => {
    selectTab(key);
    // A tab chosen by the keys keeps the focus, as a tab list's does.
    requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>(`[data-key="${key}"]`)?.focus({preventScroll: true}));
  };
  const onKeys = (event: KeyboardEvent) => {
    const at = tabs.findIndex(tab => tab.key === selected);
    const to = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
    if (to === null || !tabs[to]) return;
    event.preventDefault();
    choose(tabs[to].key);
  };
  return (
    <div className="alf-title" onMouseDown={event => event.preventDefault()} onClick={toggleAlfredMinimized}>
      <button className="ibtn alf-mark" type="button" aria-expanded={!minimized} aria-label={minimized ? 'Open the window' : 'Minimize the window'}
        onClick={event => {
          event.stopPropagation();
          toggleAlfredMinimized();
        }}><Icon name="auto_awesome" size={16} alfred /></button>
      <div ref={strip} className="alf-tabs" role="tablist" aria-label="Alfred's chats" onKeyDown={onKeys}>
        {tabs.map(tab => {
          const on = tab.key === selected;
          return (
            <div key={tab.key} className={['alf-tab', on && 'on', tab.unseen && 'unseen'].filter(Boolean).join(' ')} data-tip={tab.name}
              onClick={event => {
                event.stopPropagation();
                selectTab(tab.key);
                // Chosen with the pointer, its field takes the keys, as the card's own would.
                requestAnimationFrame(() => strip.current?.closest('.alf-window')?.querySelector<HTMLInputElement>('input[aria-label="Ask a follow-up"]:not(:disabled)')?.focus({preventScroll: true}));
              }}
              onAuxClick={event => {
                if (event.button !== 1) return;
                event.stopPropagation();
                closeTab(tab.key);
              }}>
              <button type="button" role="tab" data-key={tab.key} aria-selected={on} tabIndex={on ? 0 : -1} className="alf-tab-name">
                {tab.answering ? <Icon name="auto_awesome" size={14} alfred className="alf-tab-asking" />
                  : tab.unseen ? <span className="alf-tab-dot" role="img" aria-label="New answer" /> : null}
                <span className="ell">{tab.name}</span>
              </button>
              <button type="button" className="alf-tab-x" aria-label={`Close ${tab.name}`} tabIndex={on ? 0 : -1} onClick={event => {
                event.stopPropagation();
                closeTab(tab.key);
              }}><Icon name="close" size={14} /></button>
            </div>
          );
        })}
      </div>
      <button className="ibtn sm alf-new" type="button" aria-label="New chat" data-tip="New chat" onClick={event => {
        event.stopPropagation();
        newTab();
      }}><Icon name="add" size={16} /></button>
      <span className="alf-title-room" />
      <button className="ibtn sm" type="button" aria-label="All chats" data-tip="All chats · 5" onClick={event => {
        event.stopPropagation();
        goToAlfred();
      }}><Icon name="forum" size={16} /></button>
      <button className="ibtn sm" type="button" aria-label="Close the window" data-tip="Close the window" onClick={event => {
        event.stopPropagation();
        hideAlfredWindow();
      }}><Icon name="close" size={16} /></button>
    </div>
  );
}
