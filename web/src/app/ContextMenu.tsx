// The right-click menu. A right-click on an email, a calendar item or empty day, a story, an
// attachment or a sidebar row opens that thing's actions at the pointer. These are the ones it
// already has elsewhere (More, the floating detail, ⌘K, its keys) with their key hints, plus Copy
// items. It's the reader's More menu (`.pop.menu`), kept on screen (logic/contextMenu.ts). Its
// cursor starts on the first item. ↑ ↓ move it, Enter runs it, and an item's key runs that item.
// Esc, a press elsewhere, a scroll or the window resizing close it. An event's colours are swatches
// in the menu itself. An item with a panel shows it in its place, at the same spot. One with items
// (Add to rule) shows them there, as a list of its own with the same keys. A disabled item is drawn
// in a fainter ink without its key hint. A note (a read-only event's reason) is a quiet line the
// cursor passes over.
//
// The browser keeps its own menu on a link or field inside the thing, on selected text, inside an
// email's body (its frame never reaches here), and with ⌥ held. A right-click that closes an open
// popover, this menu included, opens neither. The phone has none.
import type {KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode} from 'react';
import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import {placeMenuAt} from '../logic/contextMenu.ts';
import type {IconName} from '../ui/glyphs.ts';
import {Icon} from '../ui/Icon.tsx';
import {isPhone} from './Phone.tsx';
import {showToast} from './toast.ts';

export interface MenuAction {
  id: string;
  label: string;
  icon: IconName;
  // Its key, as a hint ("H", "⇧U", "⌘C"). A single letter, with ⇧ or ⌘ or not, also runs it here.
  hint?: string;
  // More words ⌘K finds it by, where it's offered there too.
  keywords?: string;
  // Its whole wording, as its tip, where its label is cut to one line (a rule to join).
  tip?: string;
  run: () => void;
  // Destructive: `alert` under the pointer.
  danger?: boolean;
  disabled?: boolean;
  // A quiet line saying something, not an action: never picked, and the cursor passes over it.
  note?: boolean;
  // Items of different groups have a hairline between them.
  group?: string;
  // Picked, it shows this in its place, at the same spot, rather than running.
  panel?: (close: () => void) => ReactNode;
  // Drawn in the menu as it is, not a row to pick (an event's colour swatches). The cursor passes over it.
  inline?: (close: () => void) => ReactNode;
  // Picked, these take the menu's place, at the same spot, rather than it running (Add to rule's rules).
  items?: MenuAction[];
}

interface Open {
  x: number;
  y: number;
  actions: MenuAction[];
  n: number;
}

let state: Open | null = null;
let opened = 0;
const listeners = new Set<() => void>();
const set = (next: Open | null) => {
  state = next;
  listeners.forEach(listener => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const closeContextMenu = () => state && set(null);

// Where the menu whose pick is running was opened, in the page's pixels, only while that pick runs.
let picking: {x: number; y: number} | null = null;

/**
 * Where the right-click menu was, at the pointer, while one of its items runs: what that item opens
 * (Check in on this) opens there. Null from anywhere else (⌘K, a key).
 */
export const pickedFrom = () => picking;

// The page's zoom (styles.css: 1.075 from 1440 px, 1.25 from 2200): the pointer is in the window's pixels, the menu's place in the page's.
export const zoom = () => (document.documentElement as HTMLElement & {currentCSSZoom?: number}).currentCSSZoom || 1;

/** Whether a right-click on `owner` is Setpoint's: not with ⌥, not on a link or field inside it, not on selected text. */
export function takesContextMenu(event: ReactMouseEvent, owner: Element): boolean {
  if (event.altKey) return false;
  const target = event.target as Element;
  const inner = target.closest('a[href]:not([href="#"]), input, textarea, select, [contenteditable="true"], iframe');
  if (inner && inner !== owner && owner.contains(inner)) return false;
  const selection = window.getSelection();
  return !(selection && !selection.isCollapsed && selection.toString().trim() && selection.containsNode(target, true));
}

/**
 * Opens `actions` at the pointer for `owner` (a row, a chip, a day), taking the event, and says
 * whether it did. With nothing to offer, or where the browser keeps its menu, it leaves the event be.
 */
export function openContextMenu(event: ReactMouseEvent, owner: Element, actions: MenuAction[]): boolean {
  if (!actions.length || isPhone() || !takesContextMenu(event, owner)) return false;
  event.preventDefault();
  event.stopPropagation();
  const z = zoom();
  set({x: event.clientX / z, y: event.clientY / z, actions, n: ++opened});
  return true;
}

/**
 * Copy items: the text onto the clipboard, saying what it took ("Copied pat@contoso.example"), or
 * that it couldn't. `copied` runs once the clipboard has it.
 */
export function copyText(text: string, said = text, copied?: () => void) {
  const writing = navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error('No clipboard'));
  writing.then(() => {
    showToast(`Copied ${said}`);
    copied?.();
  }, () => showToast('Failed to copy'));
}

// A right-click (or a Ctrl-click) pressed while a popover is open only closes it: its menu, and the
// browser's, stay shut. Read on the press, before the popover's own press closes it.
let swallow = false;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', event => {
    const secondary = event.button === 2 || (event.button === 0 && event.ctrlKey);
    const target = event.target as Node;
    swallow = secondary && [...document.querySelectorAll('.pop')].some(pop => !pop.contains(target));
    // A press outside the menu closes it, as any menu's does.
    if (state && !document.querySelector('.ctx-menu')?.contains(target)) set(null);
  }, true);
  document.addEventListener('contextmenu', event => {
    if (!swallow) return;
    swallow = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

/** Whether `event` is `hint`'s key: "H", "⇧U" or "⌘C". Other hints (Del, ↵) run only from the menu's cursor. */
function isHint(hint: string | undefined, event: ReactKeyboardEvent): boolean {
  const parts = /^(⇧|⌘)?([A-Z])$/.exec(hint ?? '');
  if (!parts || event.altKey || event.ctrlKey) return false;
  const [, modifier, letter] = parts;
  return event.key.toLowerCase() === letter!.toLowerCase() && event.shiftKey === (modifier === '⇧') && event.metaKey === (modifier === '⌘');
}

export function ContextMenu() {
  const open = useSyncExternalStore(subscribe, () => state);
  return open && <Menu key={open.n} open={open} />;
}

function Menu({open}: {open: Open}) {
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{left: number; top: number; right: boolean; up: boolean} | null>(null);
  const [panel, setPanel] = useState<MenuAction | null>(null);
  const [inner, setInner] = useState<MenuAction[] | null>(null);
  const actions = inner ?? open.actions;
  const off = (action: MenuAction) => action.disabled || action.note || !!action.inline;
  const firstEnabled = (list: MenuAction[]) => Math.max(0, list.findIndex(action => !off(action)));
  const [cursor, setCursor] = useState(() => firstEnabled(actions));
  // What had focus, given back when the menu closes by its own keys or a pick.
  const [was] = useState(() => document.activeElement as HTMLElement | null);

  // Placed once measured, before it's drawn, then given the keys.
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const z = zoom();
    setPlace(placeMenuAt({x: open.x, y: open.y}, {width: element.offsetWidth, height: element.offsetHeight}, {width: window.innerWidth / z, height: window.innerHeight / z}));
  }, [open, panel, inner]);
  // Once it shows: a hidden element can't take focus. Again when its items change, as the one
  // clicked to show them took focus and is gone.
  const placed = place !== null;
  useLayoutEffect(() => {
    if (placed) menu.current?.focus({preventScroll: true});
  }, [placed, panel, inner]);

  // A scroll, the window resizing or losing focus closes it: it belongs to where the pointer was.
  useEffect(() => {
    const away = (event: Event) => {
      if (event.type === 'scroll' && menu.current?.contains(event.target as Node)) return;
      set(null);
    };
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    window.addEventListener('blur', away);
    return () => {
      window.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', away);
      window.removeEventListener('blur', away);
    };
  }, []);

  const close = () => {
    set(null);
    if (was?.isConnected) was.focus({preventScroll: true});
    else (document.activeElement as HTMLElement | null)?.blur?.();
  };
  const run = (action: MenuAction | undefined) => {
    if (!action || off(action)) return;
    if (action.panel) {
      setPanel(action);
      return;
    }
    if (action.items) {
      setInner(action.items);
      setCursor(firstEnabled(action.items));
      return;
    }
    const from = {x: open.x, y: open.y};
    close();
    // Once the menu has gone and focus is back, so it acts on the page (as ⌘K's commands do).
    requestAnimationFrame(() => {
      picking = from;
      try {
        action.run();
      } finally {
        picking = null;
      }
    });
  };
  const step = (delta: 1 | -1) => {
    for (let at = cursor + delta, tries = 0; tries < actions.length; at += delta, tries++) {
      const index = (at + actions.length) % actions.length;
      if (!off(actions[index]!)) return setCursor(index);
    }
  };

  return (
    <div ref={menu} className={panel ? 'pop menu ctx-menu panel' : 'pop menu ctx-menu'} role="menu" tabIndex={-1}
      data-right={place?.right ? '' : undefined} data-up={place?.up ? '' : undefined}
      style={place ? {left: place.left, top: place.top} : {left: open.x, top: open.y, visibility: 'hidden'}}
      onContextMenu={event => event.preventDefault()}
      onKeyDown={event => {
        // Nothing pressed here reaches the page's own keys.
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        } else if (event.key === 'Tab') {
          event.preventDefault();
          close();
        } else if (panel) {
          return;
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          step(event.key === 'ArrowDown' ? 1 : -1);
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          run(actions[cursor]);
        } else {
          const keyed = actions.find(action => isHint(action.hint, event));
          if (keyed) {
            event.preventDefault();
            run(keyed);
          }
        }
      }}>
      {panel ? panel.panel!(close) : actions.map((action, index) => action.inline ? (
        <div key={action.id} className="menu-inline" role="none">
          {index > 0 && action.group !== actions[index - 1]!.group && <div className="menu-sep" role="separator" />}
          {action.inline(close)}
        </div>
      ) : (
        <MenuRow key={action.id} action={action} divided={index > 0 && action.group !== actions[index - 1]!.group} current={index === cursor}
          onPoint={() => !off(action) && index !== cursor && setCursor(index)} onRun={() => run(action)} />
      ))}
    </div>
  );
}

function MenuRow({action, divided, current, onPoint, onRun}: {action: MenuAction; divided: boolean; current: boolean; onPoint: () => void; onRun: () => void}) {
  const classes = ['menu-i', current && !action.note && 'cur', action.danger && 'danger', action.note && 'note'].filter(Boolean).join(' ');
  return (
    <>
      {divided && <div className="menu-sep" role="separator" />}
      <button type="button" role="menuitem" className={classes} tabIndex={-1} data-tip={action.tip} disabled={action.disabled || action.note} onPointerMove={onPoint} onClick={onRun}>
        <Icon name={action.icon} size={16} alfred={action.icon === 'auto_awesome'} />
        <span className="ell">{action.label}</span>
        {action.hint && !action.disabled && !action.note && <span className="kbd">{action.hint}</span>}
      </button>
    </>
  );
}
