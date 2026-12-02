// The floating detail's motion (board 12c): one card
// that opens from its item, glides to the next one (FLIP translate on its own curve, the overshoot
// clamped at the grid's edges, retargeting mid-glide from its position and velocity), swaps its
// content and height as it goes, lifts and follows a drag, and closes or hands over to the editor.
// The rules are pure (logic/placement.ts, logic/glide.ts). This drives them frame by frame on the
// card's elements, and React renders what it publishes (the phase, the content layers, the side).
import type {CalendarOut, ItemOut} from '@setpoint/shared';
import type {Rect} from '../../../logic/calendar.ts';
import {cardKey, staysCard} from '../../../logic/detail.ts';
import {contentSlideFrom, glideDuration, glidePosition, glideSegment, glideVelocity} from '../../../logic/glide.ts';
import type {GlideSegment} from '../../../logic/glide.ts';
import {besidePopover, besideRow, clampInto, EDGE_MARGIN, placeBeside} from '../../../logic/placement.ts';
import type {Placement, Point, Side, Size} from '../../../logic/placement.ts';
import {glide, layout, motion} from '../../../tokens.ts';
import {CAL_ITEMS, findItem, heightOf, pointIn, rectIn} from '../geometry.ts';

/**
 * What the card shows: an item, the day it was picked on, and its calendar. `pane` when it was
 * clicked in the right pane, where the card then sits beside that row. `continues` is the key of the
 * item this one took the place of (a repeating task's done occurrence, its task's): the card stays as it is.
 */
export interface DetailTarget {
  item: ItemOut;
  date: string;
  calendar: CalendarOut | undefined;
  pane?: boolean;
  continues?: string;
}

/** How the card leaves when nothing is selected: Esc or the grid (close), or Edit (to the pane). */
export type DetailExit = 'close' | 'edit';

export type Phase = 'closed' | 'opening' | 'rest' | 'glide' | 'drag' | 'closing';

/** One item's content in the card. During a glide the old one fades out over the new one. */
export interface Layer {
  id: number;
  target: DetailTarget;
  role: 'in' | 'out';
}

export interface Snapshot {
  phase: Phase;
  layers: Layer[];
  side: Side | null;
  lifted: boolean;
}

/** What placing the card reads: its anchor, what not to cover, the grid, and where the anchor is drawn. */
interface Where {
  anchor: Rect;
  others: Rect[];
  bounds: Rect;
  pane: boolean;
  popover: Rect | null;
}

const keyOf = cardKey;
const visible = (phase: Phase) => phase === 'opening' || phase === 'rest' || phase === 'glide' || phase === 'drag';

const overlaps = (a: Rect, b: Rect) => a.top < b.top + b.height && a.top + a.height > b.top && a.left < b.left + b.width && a.left + a.width > b.left;

export class DetailMotion {
  private snapshot: Snapshot = {phase: 'closed', layers: [], side: null, lifted: false};
  private listeners = new Set<() => void>();

  // The elements, attached by the component.
  private section: HTMLElement | null = null;
  private scroller: HTMLElement | null = null;
  private outer: HTMLDivElement | null = null;
  private card: HTMLDivElement | null = null;
  private body: HTMLDivElement | null = null;

  attach(parts: {section?: HTMLElement | null; scroller?: HTMLElement | null; outer?: HTMLDivElement | null; card?: HTMLDivElement | null; body?: HTMLDivElement | null}) {
    if ('section' in parts) this.section = parts.section ?? null;
    if ('scroller' in parts) this.scroller = parts.scroller ?? null;
    if ('outer' in parts) {
      this.outer = parts.outer ?? null;
      // A card drawn afresh (opening again) takes its place at once.
      if (this.outer) this.apply();
    }
    if ('card' in parts) this.card = parts.card ?? null;
    if ('body' in parts) this.body = parts.body ?? null;
  }

  private target: DetailTarget | null = null;
  private shown: string | null = null;
  private waiting: DetailTarget | null = null;
  private pending: 'open' | 'glide' | null = null;
  // The layer the pending open or glide waits to see drawn before measuring it.
  private pendingLayer = 0;
  private pos: Point = {left: 0, top: 0};
  private size: Size = {width: layout.floatingDetail, height: 0};
  private bounds: Rect = {left: 0, top: 0, width: 0, height: 0};
  // Beside its item, or left where it was dropped.
  private anchored = true;
  private segment: GlideSegment | null = null;
  private started = 0;
  private frame = 0;
  private flipped = false;
  private scrollTop = 0;
  private seq = 0;
  private exitAnimation: Animation | null = null;
  private drag: {pointer: number; dx: number; dy: number; x: number; y: number; moved: boolean} | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  private publish(next: Partial<Snapshot>) {
    this.snapshot = {...this.snapshot, ...next};
    this.listeners.forEach(listener => listener());
  }

  // ---------- Geometry, read from the grid ----------

  private anchorOf(target: DetailTarget): HTMLElement | null {
    const section = this.section;
    if (!section) return null;
    const item = `[data-key="${CSS.escape(target.item.key)}"]`;
    // Its row in the right pane when picked there. Its chip in the day's open "+N" popover.
    // Else the chip on the day it was picked, an item folded into "+N" anchoring on its "+N".
    return (target.pane ? document.querySelector<HTMLElement>(`.rpane ${item}`) : null)
      ?? section.querySelector<HTMLElement>(`.daypop[data-date="${target.date}"] ${item}`)
      ?? findItem(section, target.date, target.item.key, true);
  }

  // Whether the card is beside a right-pane row, which the grid's scroll doesn't move.
  private onPane = false;

  private geometry(target: DetailTarget): Where | null {
    const section = this.section;
    const scroller = this.scroller;
    const element = this.anchorOf(target);
    if (!section || !scroller || !element) return null;
    this.scrollTop = scroller.scrollTop;
    const grid = rectIn(scroller, section);
    // Clear of the compact tier's editor as far as the card fits. A narrower grid keeps it inside.
    this.bounds = {...grid, width: Math.max(Math.min(grid.width, this.size.width + 2 * EDGE_MARGIN), grid.width - this.room)};
    // The open "+N" popover counts as one thing not to cover, its own chips with it.
    const popover = section.querySelector('.daypop');
    const others = [...section.querySelectorAll(CAL_ITEMS), ...(popover ? [popover] : [])].filter(other => other !== element).map(other => rectIn(other, section));
    const inPopover = element.closest('.daypop');
    return {anchor: rectIn(element, section), others, bounds: this.bounds, pane: !!element.closest('.rpane'), popover: inPopover ? rectIn(inPopover, section) : null};
  }

  private place(where: Where): Placement {
    this.onPane = where.pane;
    if (where.pane) return besideRow(where.anchor, this.size, where.bounds);
    if (where.popover) return besidePopover(where.anchor, where.popover, this.size, where.bounds);
    return placeBeside(where.anchor, this.size, where.bounds, where.others);
  }

  /** The card's height with `layer`'s content: the grip plus the content as it lays out. */
  private heightWith(layer: HTMLElement | null): number {
    if (!this.card || !this.body || !layer) return this.size.height;
    return this.card.offsetHeight - this.body.offsetHeight + layer.offsetHeight;
  }

  private layerElement(role: 'in' | 'out'): HTMLElement | null {
    return this.body?.querySelector<HTMLElement>(`[data-role="${role}"]`) ?? null;
  }

  private apply() {
    if (this.outer) this.outer.style.transform = `translate(${this.pos.left}px, ${this.pos.top}px)`;
  }

  private originToward(anchor: Rect | null): string {
    if (!anchor) return 'center';
    return `${anchor.left + anchor.width / 2 - this.pos.left}px ${anchor.top + anchor.height / 2 - this.pos.top}px`;
  }

  // ---------- What React tells it ----------

  /** The selected item changed (or went away, leaving by `exit`). Called in a layout effect. */
  setTarget(target: DetailTarget | null, exit: DetailExit) {
    const previous = this.target;
    this.target = target;
    const phase = this.snapshot.phase;
    if (!target) {
      this.waiting = null;
      if (visible(phase)) this.leave(exit, previous);
      return;
    }
    const key = keyOf(target);
    if (staysCard(this.shown, target) && visible(phase)) {
      // The same item, refreshed, or the item that took its place: its content changes in place.
      this.shown = key;
      this.publish({layers: this.snapshot.layers.map(layer => (layer.role === 'in' ? {...layer, target} : layer))});
      return;
    }
    if (!this.anchorOf(target)) {
      // Its chip isn't drawn yet (a link to a far month, data still coming): open once it is.
      this.waiting = target;
      if (visible(phase)) this.leave('close', previous);
      return;
    }
    this.waiting = null;
    this.begin(target);
  }

  private begin(target: DetailTarget) {
    const phase = this.snapshot.phase;
    this.shown = keyOf(target);
    if (visible(phase) && this.snapshot.layers.length) {
      if (this.drag) this.endDrag();
      // Hold the height while the new content comes in, and keep the content showing as the old.
      this.lockHeight();
      const showing = this.snapshot.layers.find(layer => layer.role === 'in');
      this.publish({layers: [...(showing ? [{...showing, role: 'out' as const}] : []), {id: ++this.seq, target, role: 'in'}]});
      this.pending = 'glide';
      this.pendingLayer = this.seq;
    } else {
      this.exitAnimation?.cancel();
      this.exitAnimation = null;
      this.stopGlide();
      this.anchored = true;
      this.publish({phase: 'opening', layers: [{id: ++this.seq, target, role: 'in'}], lifted: false});
      this.pending = 'open';
      this.pendingLayer = this.seq;
    }
  }

  /** After every render: start what a new target asked for, or keep the card by its item. */
  afterRender() {
    if (this.waiting) {
      if (this.anchorOf(this.waiting)) {
        const target = this.waiting;
        this.waiting = null;
        this.begin(target);
      }
      return;
    }
    const pending = this.pending;
    const target = this.target;
    if (!pending || !target) {
      this.follow();
      return;
    }
    // React draws the new content in the render after the one that asked for it.
    const incoming = this.layerElement('in');
    if (!incoming || incoming.dataset.layer !== String(this.pendingLayer)) return;
    const where = this.geometry(target);
    if (!where || !this.card) return;
    this.pending = null;
    this.size = {width: this.card.offsetWidth, height: this.heightWith(incoming)};
    const place = this.place(where);
    this.publish({side: place.side});
    if (pending === 'open') this.open(place, where.anchor);
    else this.glideTo(place, incoming);
  }

  // ---------- Open, close and the hand-off to Edit ----------

  private open(place: Point, anchor: Rect) {
    const card = this.card!;
    this.pos = {left: place.left, top: place.top};
    this.apply();
    this.outer!.dataset.glideFrom = '';
    card.style.transformOrigin = this.originToward(anchor);
    const animation = card.animate([{opacity: 0, transform: `scale(${glide.openScale})`}, {opacity: 1, transform: 'none'}], {duration: glide.openMs, easing: motion.ease});
    animation.onfinish = () => {
      if (this.snapshot.phase === 'opening') this.publish({phase: 'rest'});
    };
  }

  private leave(exit: DetailExit, from: DetailTarget | null) {
    const card = this.card;
    this.stopGlide();
    if (this.drag) this.endDrag();
    this.pending = null;
    this.shown = null;
    if (!card) {
      this.publish({phase: 'closed', layers: [], side: null, lifted: false});
      return;
    }
    const anchorElement = from ? this.anchorOf(from) : null;
    const anchor = anchorElement && this.section ? rectIn(anchorElement, this.section) : null;
    const edit = exit === 'edit';
    // Edit: shrinks and fades toward the right pane, over 220 ms. Close: toward its item, 120 ms.
    card.style.transformOrigin = edit ? 'right center' : this.originToward(anchor);
    const to = edit ? `translateX(${glide.editorSlidePx}px) scale(${glide.editScale})` : `scale(${glide.closeScale})`;
    const animation = card.animate([{opacity: 1, transform: 'none'}, {opacity: 0, transform: to}], {duration: edit ? glide.editMs : glide.closeMs, easing: motion.ease, fill: 'forwards'});
    this.exitAnimation = animation;
    this.publish({phase: 'closing', lifted: false});
    animation.onfinish = () => {
      if (this.exitAnimation !== animation) return;
      this.exitAnimation = null;
      this.anchored = true;
      this.publish({phase: 'closed', layers: [], side: null});
    };
  }

  // ---------- The glide ----------

  private lockHeight() {
    const body = this.body;
    if (!body) return;
    const height = heightOf(body);
    body.getAnimations().forEach(animation => animation.cancel());
    body.style.height = `${height}px`;
  }

  private glideTo(place: Point, incoming: HTMLElement | null) {
    const now = performance.now();
    let from = {...this.pos};
    let velocity = {x: 0, y: 0};
    if (this.segment) {
      // Mid-glide: from where it is, as fast as it's going. No restart, no close.
      from = glidePosition(this.segment, now - this.started);
      velocity = glideVelocity(this.segment, now - this.started);
    }
    this.anchored = true;
    this.flipped = false;
    this.outer!.dataset.glideFrom = `${Math.round(from.left)},${Math.round(from.top)}`;
    this.startSegment(glideSegment(from, place, this.size, this.bounds, velocity), now);
    this.swapContent(from, place, incoming);
  }

  private startSegment(segment: GlideSegment, now: number) {
    this.segment = segment;
    this.started = now;
    this.publish({phase: 'glide'});
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    const segment = this.segment;
    if (!segment) return;
    const elapsed = now - this.started;
    // The overshoot is already shrunk to the room at the edges. This only guards the momentum.
    this.pos = clampInto(glidePosition(segment, elapsed), this.size, this.bounds, 0);
    this.apply();
    if (elapsed >= segment.duration) {
      this.segment = null;
      this.pos = {...segment.to};
      this.apply();
      this.land();
      return;
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  /** On landing the side may flip (board 12c), once, if the card's final height asks for it. */
  private land() {
    const target = this.target;
    const where = target && this.anchored ? this.geometry(target) : null;
    if (where && this.card && !this.flipped) {
      this.size = {width: this.card.offsetWidth, height: this.heightWith(this.layerElement('in'))};
      const place = this.place(where);
      if (Math.abs(place.left - this.pos.left) > 0.5 || Math.abs(place.top - this.pos.top) > 0.5) {
        this.flipped = true;
        this.publish({side: place.side});
        this.startSegment(glideSegment(this.pos, place, this.size, this.bounds), performance.now());
        return;
      }
    }
    this.publish({phase: 'rest'});
  }

  private stopGlide() {
    cancelAnimationFrame(this.frame);
    this.segment = null;
  }

  /**
   * Old content out over 0–120 ms, new content in over 70–220 ms with its 6 px slide. The two
   * crossfade (the old layer lies over the new), so the card is never blank mid-flight. Height over 220.
   */
  private swapContent(from: Point, to: Point, incoming: HTMLElement | null) {
    const outgoing = this.layerElement('out');
    const body = this.body;
    if (outgoing) {
      const opacity = Number(getComputedStyle(outgoing).opacity);
      outgoing.getAnimations().forEach(animation => animation.cancel());
      outgoing.animate([{opacity}, {opacity: 0}], {duration: glide.oldContentOutMs, easing: motion.ease, fill: 'forwards'});
    }
    if (incoming) {
      const slide = contentSlideFrom(from, to);
      incoming.animate(
        [{opacity: 0, transform: `translate(${slide.x}px, ${slide.y}px)`}, {opacity: 1, transform: 'none'}],
        {delay: glide.newContentInFromMs, duration: glide.newContentInToMs - glide.newContentInFromMs, easing: motion.ease, fill: 'backwards'},
      );
    }
    if (body && incoming) {
      const height = heightOf(body);
      const next = incoming.offsetHeight;
      body.style.height = '';
      const animation = body.animate([{height: `${height}px`}, {height: `${next}px`}], {duration: glide.heightMs, easing: motion.ease});
      animation.onfinish = () => {
        // The old content has gone. Only what's showing stays.
        if (this.snapshot.layers.some(layer => layer.role === 'out')) this.publish({layers: this.snapshot.layers.filter(layer => layer.role === 'in')});
      };
    }
  }

  // ---------- Keeping by its item ----------

  /** At rest beside its item: if the item moved (data changed, a resize), the card glides after it. */
  private follow() {
    const target = this.target;
    if (!target || this.snapshot.phase !== 'rest' || !this.anchored) return;
    const element = this.anchorOf(target);
    if (!element) {
      // Its chip has gone (the day scrolled out of the drawn rows, a calendar toggled off).
      this.waiting = target;
      this.leave('close', null);
      return;
    }
    this.updateVisibility();
  }

  /** The grid scrolled: the card stays with its item, and hides while the item is out of view. */
  onScroll() {
    const scroller = this.scroller;
    if (!scroller) return;
    const delta = scroller.scrollTop - this.scrollTop;
    this.scrollTop = scroller.scrollTop;
    if (!visible(this.snapshot.phase) || !this.anchored || this.onPane || this.drag || !delta) return;
    this.pos = {left: this.pos.left, top: this.pos.top - delta};
    if (this.segment) {
      const {from, to} = this.segment;
      this.segment = {...this.segment, from: {left: from.left, top: from.top - delta}, to: {left: to.left, top: to.top - delta}};
    }
    this.apply();
    this.updateVisibility();
  }

  private updateVisibility() {
    const target = this.target;
    const outer = this.outer;
    if (!target || !outer || !this.section || !this.scroller) return;
    const element = this.anchorOf(target);
    const view = element?.closest<HTMLElement>('.rpane') ?? this.scroller;
    const inView = !!element && overlaps(rectIn(element, this.section), rectIn(view, this.section));
    outer.style.visibility = inView || !this.anchored ? '' : 'hidden';
  }

  /** The grid changed size: beside its item it's placed again. Dropped, it's kept inside. */
  onResize() {
    const target = this.target;
    if (!target || this.snapshot.phase !== 'rest') return;
    const where = this.geometry(target);
    if (!where || !this.card) return;
    this.fitDescription(where.bounds.height - 2 * EDGE_MARGIN);
    this.size = {width: this.card.offsetWidth, height: this.card.offsetHeight};
    this.pos = this.anchored ? this.place(where) : clampInto(this.pos, this.size, where.bounds, 0);
    this.apply();
  }

  /**
   * A description opened with More scrolls inside what the grid's height leaves the rest of the card,
   * so the whole card, Edit included, fits a grid shortened by the check-in band. Never under 3 lines.
   */
  private fitDescription(room: number) {
    const open = this.card?.querySelector<HTMLElement>('.fd-desc.open');
    if (!this.card || !open) return;
    const rest = this.card.offsetHeight - open.offsetHeight;
    open.style.setProperty('--descRoom', `${Math.max(60, Math.floor(room - rest))}px`);
  }

  /** The right pane scrolled: a card beside one of its rows keeps level with it. */
  onPaneScroll() {
    if (this.onPane && this.anchored && !this.drag && this.snapshot.phase === 'rest') this.onResize();
  }

  // ---------- Room for the editor ----------

  // Px at the grid's right edge kept clear, and where the card was before it moved to make room.
  private room = 0;
  private beforeRoom: {pos: Point; anchored: boolean} | null = null;

  /**
   * The compact tier's editor lies over the grid's right side: the card glides clear of it while it's
   * open, and back to where it was once it closes, unless it was dragged meanwhile.
   */
  makeRoom(room: number) {
    if (room === this.room) return;
    const making = room > 0 && this.room === 0;
    this.room = room;
    const target = this.target;
    if (!target || this.snapshot.phase !== 'rest' || !this.card) {
      if (!making) this.beforeRoom = null;
      return;
    }
    const where = this.geometry(target);
    if (!where) return;
    this.size = {width: this.card.offsetWidth, height: this.card.offsetHeight};
    let to: Point;
    if (making) {
      this.beforeRoom = {pos: {...this.pos}, anchored: this.anchored};
      to = clampInto(this.pos, this.size, where.bounds);
      // Its own place meanwhile, not its item's, so landing doesn't put it back beside the item.
      this.anchored = false;
    } else {
      // Back beside its item if it was there (the grid may have scrolled meanwhile), else where it was left.
      this.anchored = this.beforeRoom?.anchored ?? this.anchored;
      to = this.anchored ? this.place(where) : this.beforeRoom?.pos ?? this.pos;
      this.beforeRoom = null;
    }
    if (Math.abs(to.left - this.pos.left) < 0.5 && Math.abs(to.top - this.pos.top) < 0.5) return;
    this.slideTo(to);
  }

  private roomAnimation: Animation | null = null;

  /**
   * Out of the editor's way and back. The browser runs the move (a transform animation), so the
   * editor drawing itself meanwhile doesn't stall it. It runs on the standard curve with no
   * overshoot, and the card stays at rest throughout. A move under way is taken on from where it has
   * got to.
   */
  private slideTo(to: Point) {
    const outer = this.outer;
    if (!outer) return;
    const shown = new DOMMatrixReadOnly(getComputedStyle(outer).transform);
    const from = this.roomAnimation ? {left: shown.m41, top: shown.m42} : {...this.pos};
    this.roomAnimation?.cancel();
    this.pos = to;
    this.apply();
    const at = (point: Point) => `translate(${point.left}px, ${point.top}px)`;
    const animation = outer.animate([{transform: at(from)}, {transform: at(to)}],
      {duration: glideDuration(Math.hypot(to.left - from.left, to.top - from.top)), easing: motion.ease});
    this.roomAnimation = animation;
    animation.onfinish = () => {
      if (this.roomAnimation === animation) this.roomAnimation = null;
    };
  }

  // ---------- Drag, from the grip ----------

  pointerDown(event: PointerEvent, grip: Element) {
    if (event.button !== 0 || !visible(this.snapshot.phase) || !this.section) return;
    event.preventDefault();
    grip.setPointerCapture?.(event.pointerId);
    if (this.segment) {
      this.pos = clampInto(glidePosition(this.segment, performance.now() - this.started), this.size, this.bounds, 0);
      this.stopGlide();
      this.apply();
    }
    const at = pointIn(event.clientX, event.clientY, this.section);
    this.drag = {pointer: event.pointerId, dx: at.left - this.pos.left, dy: at.top - this.pos.top, x: event.clientX, y: event.clientY, moved: false};
    if (this.card) this.size = {width: this.card.offsetWidth, height: this.card.offsetHeight};
    this.publish({phase: 'drag', lifted: true});
  }

  pointerMove(event: PointerEvent) {
    const drag = this.drag;
    const section = this.section;
    if (!drag || drag.pointer !== event.pointerId || !section || !this.scroller) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 2) return;
    drag.moved = true;
    // 1:1 with the pointer, inside the grid as it is now.
    const at = pointIn(event.clientX, event.clientY, section);
    this.bounds = rectIn(this.scroller, section);
    this.pos = clampInto({left: at.left - drag.dx, top: at.top - drag.dy}, this.size, this.bounds, 0);
    this.apply();
  }

  pointerUp(event: PointerEvent) {
    const drag = this.drag;
    if (!drag || drag.pointer !== event.pointerId) return;
    this.endDrag();
  }

  private endDrag() {
    const drag = this.drag;
    this.drag = null;
    if (drag?.moved) {
      // Dropped: it stays here, detached, until the next item glides it away (board 12d).
      this.anchored = false;
      this.pos = {left: Math.round(this.pos.left), top: Math.round(this.pos.top)};
      this.apply();
      if (this.outer) this.outer.style.visibility = '';
    }
    this.publish({phase: 'rest', lifted: false});
  }

  dispose() {
    this.stopGlide();
    this.exitAnimation?.cancel();
    this.roomAnimation?.cancel();
  }
}
