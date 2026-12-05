// Alfred's window: the chats open as tabs (search/alfred.ts), at the right end of the composer
// windows' row over any desktop page, while no place on screen shows the selected tab inline. Its
// title bar is drawn as a composer window's: Alfred's mark, which folds the window to its bar and
// back as the bar's own empty part does, then the tabs, each named by its chat and closed by its ×
// (or a middle click), and + for New chat, then All chats, his page as it was left, and × to
// put the window away on this device, its tabs left open, until a tab is chosen here
// (search/alfred.ts). Folded, the tabs have no ×, so reaching to open the window can't close one. A
// tab shows Alfred's mark twinkling while it's answering, Ask's hand while he waits there for Allow
// or Deny (folded too, so a question waiting from a reload or another screen shows), and the unread dot when an answer landed
// while another was selected. The tabs shrink to fit the bar, down to a few words each, then the strip
// scrolls, keeping the selected tab in sight. A tab clicked gives its field the keys. They're a tab
// list: ← and → move between them, Home and End go to the first and the last, the focus staying on
// the tabs. A tab's right-click menu (folded or not, answering or not) has Close, Open on Alfred's
// page, Rename (on his page, its name a field), Archive and Delete, these three doing what the chat's
// own tools do with their Undo. A tab with no chat yet (New chat's, or a first question on its way)
// has Close only. Its items show no keys: the page's letters don't act in the window.
//
// Open, the window fits its tab, up to the room it has, and choosing another tab glides it from the
// last tab's height to the new one's (motion.medium), so the window never jumps. An empty tab (New
// chat's) is Alfred's day in short: his mark, the field, and the check-ins Ready to read and Coming
// up (alfred/AlfredDay.tsx). Under the bar, any other tab is the Answer card: a follow-up continues
// it, an email's row opens it in the Inbox's reader, and an item's row opens its detail card beside
// the window. Beside a composer window on a narrow desktop, the window narrows so the composer keeps
// its toolbar whole.
// Esc in the window closes the selected tab; elsewhere it leaves the window alone, as with composer
// windows.
import {useLayoutEffect, useRef, useState} from 'react';
import type {KeyboardEvent, MouseEvent as ReactMouseEvent} from 'react';
import {timeZone} from '../../api/auth.ts';
import {openMessage} from '../../api/mail.ts';
import {alfredWindowWidth} from '../../logic/composer.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useComposers} from '../compose/composer.ts';
import {useAccounts} from '../accounts.ts';
import {useNow} from '../clock.ts';
import {goTo, navigate, useRoute} from '../router.ts';
import {toastFailure} from '../toast.ts';
import type {AlfredTab} from './alfred.ts';
import {alfredOf, closeTab, hideAlfredWindow, newTab, scopedEmail, selectTab, toggleAlfredMinimized, useAlfredMinimized, useAlfredTabs, useAlfredThread, useAlfredWindowed, useSelectedTab} from './alfred.ts';
import {AnswerCard} from './AnswerCard.tsx';
import {motion} from '../../tokens.ts';
import {AlfredDayBlock} from '../alfred/AlfredDay.tsx';
import {chatActions, startRenaming} from '../alfred/AlfredPage.tsx';
import {chatRoute} from '../alfred/chats.ts';
import {openContextMenu} from '../ContextMenu.tsx';
import type {MenuAction} from '../ContextMenu.tsx';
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
  // The window's height as last laid out, and the tab it was for: choosing another glides from it.
  const box = useRef<HTMLElement>(null);
  const last = useRef<{key: string; height: number} | null>(null);
  const glide = useRef<Animation | null>(null);
  const key = shown ? thread.key : null;
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || key === null) {
      last.current = null;
      return;
    }
    const height = element.offsetHeight;
    const was = last.current;
    if (was && was.key !== key && !minimized && Math.abs(was.height - height) > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // A glide under way gives way to the new one, which starts from where it had got to.
      glide.current?.cancel();
      // No scrollbar while it glides: the content is taller than the window until the glide ends,
      // and a scrollbar coming and going would rewrap its lines.
      element.style.overflowY = 'hidden';
      const animation = element.animate([{height: `${was.height}px`}, {height: `${height}px`}], {duration: motion.medium, easing: motion.ease});
      const done = () => {
        if (glide.current === animation) element.style.overflowY = '';
      };
      animation.onfinish = done;
      animation.oncancel = done;
      glide.current = animation;
    }
    const observer = new ResizeObserver(() => {
      last.current = {key, height: element.offsetHeight};
    });
    last.current = {key, height};
    observer.observe(element);
    return () => observer.disconnect();
  }, [key, minimized]);
  if (!thread || !windowed) return null;
  const alfred = alfredOf(thread);
  const empty = !thread.turns.length && thread.waiting === null && !thread.restoring && thread.error === null;
  const close = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.stopPropagation();
    alfred.close();
  };
  return (
    <div ref={row} className="cmp-windows alf-windows">
      <section ref={box} className={minimized ? 'alf-window min' : 'alf-window'} aria-label="Alfred's window" onKeyDown={close}
        style={room ? {width: alfredWindowWidth(room, beside, minimized)} : {visibility: 'hidden'}}>
        <TitleBar minimized={minimized} />
        {/* Each tab its own card, so a field's words and a card's folds stay with their tab. */}
        {empty ? (
          <div key={thread.key} className="alf-empty">
            <AlfredDayBlock windowed focus={!minimized} onAsk={question => alfred.ask(question)} onClose={alfred.close} />
          </div>
        ) : <AnswerCard key={thread.key} alfred={alfred} scoped={scopedEmail(thread.origin) !== null} openId={route.page === 'inbox' ? route.open : null} accounts={accounts} now={now} timeZone={timeZone()}
          windowed focusField={!thread.turns.length && thread.waiting === null && !thread.restoring} onOpen={id => {
            navigate({page: 'inbox', open: id});
            void openMessage(id).catch(toastFailure('Failed to mark read'));
          }} />}
      </section>
    </div>
  );
}

/** A tab's right-click: Close, and for a chat Open on Alfred's page, Rename, Archive and Delete. */
function onTabMenu(event: ReactMouseEvent<HTMLElement>, tab: AlfredTab) {
  const id = tab.conversation;
  const close: MenuAction = {id: 'close', group: 'tab', label: 'Close', icon: 'close', run: () => closeTab(tab.key)};
  if (id === null) {
    openContextMenu(event, event.currentTarget, [close]);
    return;
  }
  // A tab's chat is never archived: archiving closes it.
  const actions = chatActions(id, tab.name, false, () => {
    navigate(chatRoute(id));
    startRenaming(id);
  });
  openContextMenu(event, event.currentTarget, [
    close,
    {id: 'page', group: 'tab', label: 'Open on Alfred’s page', icon: 'forum', run: () => navigate(chatRoute(id))},
    {id: 'rename', group: 'act', label: 'Rename', icon: 'edit', run: actions.rename},
    {id: 'archive', group: 'act', label: 'Archive', icon: 'archive', run: actions.archive},
    {id: 'delete', group: 'act', label: 'Delete', icon: 'delete', danger: true, run: actions.remove},
  ]);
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
                requestAnimationFrame(() => strip.current?.closest('.alf-window')?.querySelector<HTMLInputElement>(':is(input[aria-label="Ask a follow-up"], input[aria-label="Ask Alfred"]):not(:disabled)')?.focus({preventScroll: true}));
              }}
              onContextMenu={event => onTabMenu(event, tab)}
              onAuxClick={event => {
                if (event.button !== 1) return;
                event.stopPropagation();
                closeTab(tab.key);
              }}>
              <button type="button" role="tab" data-key={tab.key} aria-selected={on} tabIndex={on ? 0 : -1} className="alf-tab-name">
                {tab.paused ? <span className="alf-tab-paused" role="img" aria-label="Waiting for you"><Icon name="back_hand" size={14} /></span>
                  : tab.answering ? <Icon name="auto_awesome" size={14} alfred className="alf-tab-asking" />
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
        goTo('alfred');
      }}><Icon name="forum" size={16} /></button>
      <button className="ibtn sm" type="button" aria-label="Close the window" data-tip="Close the window" onClick={event => {
        event.stopPropagation();
        hideAlfredWindow();
      }}><Icon name="close" size={16} /></button>
    </div>
  );
}
