// The month grid: the weekday row, then weeks as 176 px rows that scroll without end through months.
// Only the rows in view (and two each side) are drawn, placed by their week. So a row's top is
// always `row × 176` inside the track: the geometry cards and drags are placed by. Days outside the
// month the grid shows take `panel` at 60%, weekends 40%, the selected day `sub`. What doesn't fit
// a cell folds into "+N", whose popover lists the day.
// Board 15: a chip pressed and moved lifts (tilt −1.5°, scale 1.04, the popover shadow) and follows
// the pointer. Its place becomes a dashed ghost, the day under it is marked and a tooltip names the
// day and time. Letting go on another day drops it there.
// A drag held near the grid's top or bottom edge scrolls it (faster nearer the edge), and an
// item in the "+N" popover drags out of it onto another day.
// The lift eases in. The day under a drag takes the item's colour and shows the slot it would land
// in. On the drop the chip settles from where it was lifted into its place.
// Paging and Today glide the grid to their month over 260 ms (from five rows short when it's further
// than ten). A new page mid-glide goes on from where it is. The wheel, a touch or a press stops it.
// An all-day event, and a timed one of 24 hours or more, is one bar across its days, in a lane it
// keeps across its week row as Week's all-day row does (laneLayout). Each row draws its bars over its
// cells, and each day lists its other items under its lowest lane. A bar grabbed by a later day
// keeps that day under the pointer, and the days it would cover are marked while it's dragged.
import type {CalendarOut, ItemOut, WeatherDayOut} from '@setpoint/shared';
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {CSSProperties, PointerEvent as ReactPointerEvent, ReactNode, RefObject} from 'react';
import {CELL, chipTime, dayHead, dayLines, dayOfWeek, dayTitle, FIRST_WEEK, glideStart, isWeekend, lineTop, withSlot, monthAtScroll, monthEdges, monthOf, monthTopRow, rowsInView, weatherOf, weekIndex, weekOutOfView, WEEK_COUNT} from '../../logic/calendar.ts';
import type {Rect} from '../../logic/calendar.ts';
import {standardEase} from '../../logic/glide.ts';
import {addDays, daysBetween} from '../../logic/format.ts';
import {canMove, dayOf, droppedOn, dropChange, dropLabel, edgeScroll, movedItem} from '../../logic/manipulate.ts';
import {barDays, isAllDayBar, laneLayout, weekStart} from '../../logic/week.ts';
import type {AllDayLine, BarPiece, DayMore, LaneLayout} from '../../logic/week.ts';
import type {Point} from '../../logic/placement.ts';
import {drag as dragTokens, glide, layout, monthPaging, motion} from '../../tokens.ts';
import {Icon} from '../../ui/Icon.tsx';
import {calendarColourVar} from '../calendarColour.ts';
import {Chip, useRingColour} from './Chip.tsx';
import type {ChipLook} from './Chip.tsx';
import {DayPopover} from './DayPopover.tsx';
import {FileDropTip} from './FileDrop.tsx';
import type {FileDropBinding} from './FileDrop.tsx';
import {FloatingDetail} from './detail/FloatingDetail.tsx';
import {pointIn, rectIn} from './geometry.ts';
import type {FloatingDetailProps} from './detail/FloatingDetail.tsx';
import {pulseToday, stopGliding} from './view.ts';
import type {ScrollRequest} from './view.ts';

const ROW = layout.monthRow;
const ease = standardEase(motion.ease);
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const NO_ITEMS: ItemOut[] = [];

export interface MonthGridProps {
  // The month the grid shows (its days aren't tinted as outside).
  shown: string;
  today: string;
  selectedDay: string;
  // Every item drawn solid: the selected one, or several (multi-select).
  selected: Set<string>;
  // Items drawn as ghosts: a draft, a drop's origin while it waits.
  looks: Map<string, ChipLook>;
  byDay: Map<string, ItemOut[]>;
  // The items drawn, once each (the calendars shown): the bars come from these.
  items: ItemOut[];
  weather: Map<string, WeatherDayOut>;
  calendars: Map<number, CalendarOut>;
  now: number;
  timeZone: string;
  scroll: ScrollRequest | null;
  popover: string | null;
  onShownMonth: (month: string) => void;
  onSelectDay: (date: string) => void;
  onSelectItem: (item: ItemOut, date: string, rect: Rect, additive: boolean) => void;
  onPopover: (date: string | null) => void;
  // A chip dropped on another day.
  onDrop: (item: ItemOut, from: string, to: string) => void;
  // A day's + : a new event on it.
  onNew: (date: string) => void;
  // A task chip's ring: complete the task, or reopen a done one.
  onComplete?: (task: ItemOut) => void;
  // The floating detail, drawn in the month section over the grid and placed by its geometry.
  detail?: Omit<FloatingDetailProps, 'section' | 'scroller'>;
  // Overlays anchored to items (the drop prompt, the failed card), drawn in the month section.
  overlays?: ReactNode;
  // A file dragged over the section, which takes its drop (FileDrop.tsx).
  fileDrop?: FileDropBinding;
  // Arriving from Week: it settles out around this height in the section, the selected week's row.
  enter?: number | null;
  onEntered?: () => void;
}

interface Drag {
  item: ItemOut;
  // The day grabbed: a chip's own, a bar's under the pointer as it was pressed.
  from: string;
  width: number;
  grab: Point;
  // The lifted chip's top left in the section.
  at: Point;
  to: string | null;
}

export function MonthGrid(props: MonthGridProps) {
  const {shown, today, selectedDay, selected, looks, byDay, items, weather, calendars, now, timeZone, scroll, popover, onShownMonth, onSelectDay, onSelectItem, onPopover, onDrop, onNew, onComplete, detail, overlays, fileDrop, enter = null, onEntered} = props;
  const section = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState(() => rowsInView(monthTopRow(monthOf(selectedDay)) * ROW, 1000));
  // Requests made before this grid was drawn are already answered by its first position.
  const handled = useRef(scroll?.seq ?? 0);
  const [drag, setDrag] = useState<Drag | null>(null);
  // A drop to settle: the item, the day, and where its lifted chip was in the section.
  const settling = useRef<{key: string; to: string; week: string; at: Point; until: number} | null>(null);
  const ring = useRingColour();
  // A pressed chip, with its width and the pointer's place in it as it was pressed: the press's .97
  // (80 ms) shrinks it from then on, and the lift takes its own size, however long it's held.
  const press = useRef<{item: ItemOut; from: string; x: number; y: number; width: number; grab: Point} | null>(null);
  const latestDrop = useRef(onDrop);
  const latestZone = useRef(timeZone);
  useEffect(() => {
    latestDrop.current = onDrop;
    latestZone.current = timeZone;
  });

  function measure() {
    const element = scroller.current;
    if (!element) return;
    const next = rowsInView(element.scrollTop, element.clientHeight);
    setRows(current => (current.first === next.first && current.last === next.last ? current : next));
    onShownMonth(monthAtScroll(element.scrollTop, element.clientHeight));
  }

  // The first paint opens on the selected day's month, its 1st's row at the top.
  useLayoutEffect(() => {
    const element = scroller.current!;
    element.scrollTop = monthTopRow(monthOf(selectedDay)) * ROW;
    measure();
    stopGliding();
    // Only once: later moves come from scroll requests.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Paging's glide: the frame it's on and the scroll it's going to.
  const gliding = useRef<{frame: number; to: number} | null>(null);
  const stopGlide = () => {
    if (!gliding.current) return;
    cancelAnimationFrame(gliding.current.frame);
    gliding.current = null;
    stopGliding();
  };
  useEffect(() => () => stopGlide(), []);
  // `landed` runs once it's there (Today's pulse), not when it's stopped or sent elsewhere.
  const glideTo = (element: HTMLElement, to: number, landed?: () => void) => {
    // Mid-glide it goes on from where it is. From rest, a far month is first brought within reach.
    const from = gliding.current ? element.scrollTop : glideStart(element.scrollTop, to);
    if (gliding.current) cancelAnimationFrame(gliding.current.frame);
    gliding.current = null;
    element.scrollTop = from;
    const land = () => {
      gliding.current = null;
      stopGliding();
      // The rows it lands on are drawn on the next frame's scroll.
      if (landed) requestAnimationFrame(landed);
    };
    if (from === to) {
      land();
      return;
    }
    const begin = performance.now();
    const step = (time: number) => {
      const progress = Math.min(1, Math.max(0, (time - begin) / monthPaging.glideMs));
      element.scrollTop = from + (to - from) * ease(progress);
      if (progress < 1) gliding.current = {frame: requestAnimationFrame(step), to};
      else land();
    };
    gliding.current = {frame: requestAnimationFrame(step), to};
  };

  // Paging, Today, the mini-month and links from elsewhere move the grid.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!scroll || !element || scroll.seq <= handled.current) return;
    handled.current = scroll.seq;
    if (scroll.kind === 'month') {
      const to = monthTopRow(scroll.month) * ROW;
      if (scroll.how === 'jump') {
        stopGlide();
        element.scrollTop = to;
      } else glideTo(element, to, scroll.how === 'today' ? pulseToday : undefined);
    } else {
      // A day in view where a glide is going stays put (Today's day, as it lands), its week partly
      // in view included.
      const at = gliding.current?.to ?? element.scrollTop;
      if (weekOutOfView((weekIndex(scroll.date) - FIRST_WEEK) * ROW, at, element.clientHeight, ROW)) {
        stopGlide();
        element.scrollTop = monthTopRow(monthOf(scroll.date)) * ROW;
      }
    }
    measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scroll]);

  useEffect(() => {
    const element = scroller.current!;
    const observer = new ResizeObserver(() => measure());
    observer.observe(element);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A press on a chip that moves past the threshold lifts it. Letting go drops it on the day under
  // the pointer. The pointer is followed on the document, so a fast move off the chip still counts.
  useEffect(() => {
    let current: Drag | null = null;
    // The pointer as last seen, and the frame that scrolls the grid while it's held near an edge.
    const pointer = {x: 0, y: 0};
    let frame = 0;
    const update = (next: Drag | null) => {
      current = next;
      setDrag(next);
    };
    const dayAt = (x: number, y: number) => (document.elementFromPoint(x, y)?.closest('.cal-grid .cell') as HTMLElement | null)?.dataset.date ?? null;
    const edge = () => {
      frame = 0;
      const host = section.current;
      const element = scroller.current;
      if (!current || !host || !element) return;
      const box = rectIn(element, host);
      const step = edgeScroll(pointIn(pointer.x, pointer.y, host).top, box.top, box.top + box.height);
      if (step) {
        element.scrollTop += step;
        // The days move under a still pointer.
        update({...current, to: dayAt(pointer.x, pointer.y) ?? current.to});
      }
      frame = requestAnimationFrame(edge);
    };
    const stopEdge = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const onMove = (event: PointerEvent) => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      const pressed = press.current;
      const host = section.current;
      if (!pressed || !host) return;
      if (!current) {
        if (Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < dragTokens.thresholdPx) return;
        const start = pointIn(pressed.x, pressed.y, host);
        current = {item: pressed.item, from: pressed.from, width: pressed.width, grab: pressed.grab, at: {left: start.left - pressed.grab.left, top: start.top - pressed.grab.top}, to: pressed.from};
        onPopover(null);
        frame = requestAnimationFrame(edge);
      }
      const point = pointIn(event.clientX, event.clientY, host);
      update({...current, at: {left: point.left - current.grab.left, top: point.top - current.grab.top}, to: dayAt(event.clientX, event.clientY) ?? current.to});
    };
    const end = (event: PointerEvent, drop: boolean) => {
      const done = current;
      press.current = null;
      if (!done) return;
      stopEdge();
      update(null);
      // The click that ends a drag isn't a click on what's under it.
      const swallow = (click: MouseEvent) => click.stopPropagation();
      window.addEventListener('click', swallow, {capture: true, once: true});
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      const to = dayAt(event.clientX, event.clientY) ?? done.to;
      const own = dayOf(done.item, latestZone.current);
      if (drop && to && to !== done.from && own) {
        // The day grabbed lands where it's let go: the item moves by as many days.
        const starts = droppedOn(done.item, done.from, to, latestZone.current);
        settling.current = {key: done.item.key, to: starts, week: weekStart(to), at: done.at, until: Date.now() + 1000};
        latestDrop.current(done.item, own, starts);
      }
    };
    const onUp = (event: PointerEvent) => end(event, true);
    const onCancel = (event: PointerEvent) => end(event, false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && current) {
        event.preventDefault();
        event.stopPropagation();
        press.current = null;
        stopEdge();
        update(null);
      }
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onCancel);
      document.removeEventListener('keydown', onKey, true);
      stopEdge();
    };
  }, [onPopover]);

  const onPress = (item: ItemOut, date: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !canMove(item) || item.id < 0) return;
    const host = section.current;
    if (!host) return;
    const box = rectIn(event.currentTarget, host);
    const start = pointIn(event.clientX, event.clientY, host);
    // A bar is grabbed by the day under the pointer, and lifts one day wide with the pointer in it.
    const row = event.currentTarget.closest<HTMLElement>('.mbars');
    if (row?.dataset.week) {
      const span = rectIn(row, host);
      const column = Math.max(0, Math.min(6, Math.floor(((start.left - span.left) / span.width) * 7)));
      const left = span.left + (column * span.width) / 7 + CELL.padLeft;
      const width = span.width / 7 - CELL.padLeft - CELL.padRight;
      press.current = {item, from: addDays(row.dataset.week, column), x: event.clientX, y: event.clientY, width, grab: {left: Math.max(0, Math.min(width, start.left - left)), top: start.top - box.top}};
      return;
    }
    press.current = {item, from: date, x: event.clientX, y: event.clientY, width: box.width, grab: {left: start.left - box.left, top: start.top - box.top}};
  };

  const onScroll = () => {
    if (popover) onPopover(null);
    measure();
  };

  // Dropped, the chip settles from its lift into its place: its
  // tilt, scale and shadow ease out on the glide's curve over 180 ms, from where the lift was.
  useLayoutEffect(() => {
    const landing = settling.current;
    const host = section.current;
    if (!landing || !host) return;
    if (Date.now() > landing.until) {
      settling.current = null;
      return;
    }
    // A recurring event's drop asks first, its prompt anchored to where it waits: that one doesn't move.
    if (host.querySelector(`[data-cal-grid] [data-key="${CSS.escape(`moving:${landing.key}`)}"]`)) {
      settling.current = null;
      return;
    }
    // A chip in its day's cell, a bar's piece in the row it was let go in.
    const chip = host.querySelector<HTMLElement>(`.cell[data-date="${landing.to}"] [data-key="${CSS.escape(landing.key)}"]`)
      ?? host.querySelector<HTMLElement>(`.mbars[data-week="${landing.week}"] [data-key="${CSS.escape(landing.key)}"]`);
    if (!chip) return;
    settling.current = null;
    const box = rectIn(chip, host);
    chip.animate([
      {transform: `translate(${landing.at.left - box.left}px, ${landing.at.top - box.top}px) ${getComputedStyle(host).getPropertyValue('--lift')}`, boxShadow: 'var(--shadow-pop)'},
      {transform: 'none', boxShadow: '0 0 0 transparent'},
    ], {duration: motion.medium, easing: glide.easing});
  });

  const cellLooks = drag ? new Map([...looks, [drag.item.key, 'ghost' as const]]) : looks;
  // Where a drag would land: the day the item would start on, as moved.
  const landing = drag && drag.to && drag.to !== drag.from ? (() => {
    const changes = dropChange(drag.item, droppedOn(drag.item, drag.from, drag.to, timeZone), timeZone);
    return changes ? movedItem(drag.item, changes) : null;
  })() : null;
  const dragBar = !!drag && isAllDayBar(drag.item);
  // A bar's drag marks every day it would cover. A chip's marks the day under it, with its slot.
  const covered = landing && dragBar ? barDays(landing, timeZone) : null;
  const dropping = (date: string) => (covered ? date >= covered.first && date <= covered.last : !!landing && drag!.to === date);
  const slotDay = landing && !dragBar ? drag!.to : null;
  const bars = useMemo(() => items.filter(isAllDayBar), [items]);
  // Each day's items but its bars, in the day's order.
  const othersOn = useMemo(() => {
    const others = new Map([...byDay].map(([date, list]) => [date, list.filter(item => !isAllDayBar(item))]));
    return (date: string) => others.get(date) ?? NO_ITEMS;
  }, [byDay]);
  const laidOut = (start: string, slot: ItemOut | null, day: string | null) =>
    laneLayout(bars, start, timeZone, date => (slot && date === day ? withSlot(othersOn(date), slot) : othersOn(date)), dayLines());
  const layouts = useMemo(() => {
    const map = new Map<number, LaneLayout>();
    for (let row = rows.first; row <= rows.last; row += 1) map.set(row, laneLayout(bars, dayOfWeek(FIRST_WEEK + row, 0), timeZone, othersOn, dayLines()));
    return map;
  }, [rows, bars, othersOn, timeZone]);
  const liftedColour = drag ? (drag.item.kind === 'task' ? 'var(--ink3)' : calendarColourVar(drag.item.colour ?? calendars.get(drag.item.calendar_id)?.colour, 'var(--cool)')) : undefined;
  const cells = [];
  const layers = [];
  for (let row = rows.first; row <= rows.last; row += 1) {
    const start = dayOfWeek(FIRST_WEEK + row, 0);
    // The row a chip's slot is in lays its days out with the slot.
    const layout = slotDay && weekStart(slotDay) === start ? laidOut(start, landing, slotDay) : layouts.get(row)!;
    for (let day = 0; day < 7; day += 1) {
      const date = addDays(start, day);
      cells.push(
        <DayCell key={date} date={date} {...{shown, today, selectedDay, selected, now, timeZone, calendars, section}} looks={cellLooks}
          lines={layout.lines.filter(line => line.column === day)} more={layout.more.find(one => one.column === day) ?? null} liftedColour={liftedColour} forecast={weather.get(date)} open={popover === date} dropping={dropping(date)}
          onSelectDay={onSelectDay} onSelectItem={onSelectItem} onPopover={onPopover} onPress={onPress} onNew={onNew} onComplete={onComplete} />,
      );
    }
    layers.push(
      <div key={`bars:${start}`} className="mbars" data-week={start} style={{top: (row - rows.first) * ROW}}>
        {layout.pieces.map(piece => (
          <BarPieceView key={`${piece.item.key}:${piece.from}`} piece={piece} {...{selected, now, timeZone, calendars, section}} look={cellLooks.get(piece.item.key)}
            onSelectItem={onSelectItem} onPress={onPress} onComplete={onComplete} />
        ))}
      </div>,
    );
  }

  // The "+N" popover lists the whole day: the bars over it in lane order, then the rest.
  const popoverItems = useMemo(() => {
    if (!popover) return NO_ITEMS;
    const layout = laneLayout(bars, weekStart(popover), timeZone, othersOn, dayLines());
    const column = daysBetween(weekStart(popover), popover);
    return [...layout.bars.filter(bar => bar.from <= column && bar.to >= column).map(bar => bar.item), ...othersOn(popover)];
  }, [popover, bars, othersOn, timeZone]);
  return (
    <section className={drag ? 'cal-month dragging' : 'cal-month'} aria-label="Month" ref={section} data-cal-section {...fileDrop?.handlers} data-file-drop={fileDrop?.over ?? undefined} data-enter={enter === null ? undefined : 'out'}
      style={enter === null ? undefined : {'--zoom-y': `${enter}px`} as CSSProperties}
      onAnimationEnd={event => event.target === event.currentTarget && onEntered?.()}>
      <div className="cal-dow">{WEEKDAYS.map(name => <span key={name}>{name}</span>)}</div>
      <div className="cal-scroll" ref={scroller} onScroll={onScroll} onWheel={stopGlide} onTouchStart={stopGlide} onPointerDown={stopGlide} data-cal-scroll>
        <div className="cal-track" style={{height: WEEK_COUNT * ROW}}>
          <div className="cal-grid" style={{top: rows.first * ROW}} data-cal-grid>{cells}{layers}</div>
        </div>
      </div>
      {popover && popoverItems.length > 0 && (
        <DayPopover key={popover} date={popover} items={popoverItems} section={section} {...{selected, calendars, now, timeZone}}
          onSelectItem={(item, chip, additive) => onSelectItem(item, popover, rectIn(chip, section.current!), additive)} onClose={() => onPopover(null)}
          onPress={(item, event) => onPress(item, popover, event)} onComplete={onComplete} />
      )}
      {detail && <FloatingDetail {...detail} section={section} scroller={scroller} />}
      {overlays}
      {fileDrop && <FileDropTip over={fileDrop.over} />}
      {drag && (
        <>
          <div className={drag.item.kind === 'task' ? 'tk sel lift' : 'ev sel lift'} aria-hidden="true"
            style={{left: drag.at.left, top: drag.at.top, width: drag.width, '--c': liftedColour} as CSSProperties}>
            {drag.item.kind === 'task'
              ? <><span className="ring" style={ring(drag.item.project)} />{chipTime(drag.item, timeZone) && <span className="t">{chipTime(drag.item, timeZone)}</span>}{drag.item.title}</>
              : <>{chipTime(drag.item, timeZone) && <span className="t">{chipTime(drag.item, timeZone)}</span>}{drag.item.title}</>}
          </div>
          <div className="drag-tip num" role="status" style={{left: drag.at.left + dragTokens.tipOffset.left, top: drag.at.top + dragTokens.tipOffset.top}}>
            {dropLabel(drag.item, droppedOn(drag.item, drag.from, drag.to ?? drag.from, timeZone), timeZone)}
          </div>
        </>
      )}
    </section>
  );
}

interface DayCellProps {
  date: string;
  shown: string;
  today: string;
  selectedDay: string;
  selected: Set<string>;
  looks: Map<string, ChipLook>;
  // Its items other than bars, each on its line (under the lowest lane over the day), and its "+N".
  lines: AllDayLine[];
  more: DayMore | null;
  // A drag over this day: its colour.
  liftedColour: string | undefined;
  forecast: WeatherDayOut | undefined;
  calendars: Map<number, CalendarOut>;
  now: number;
  timeZone: string;
  open: boolean;
  dropping: boolean;
  section: RefObject<HTMLElement | null>;
  onSelectDay: (date: string) => void;
  onSelectItem: (item: ItemOut, date: string, rect: Rect, additive: boolean) => void;
  onPopover: (date: string | null) => void;
  onPress: (item: ItemOut, date: string, event: ReactPointerEvent<HTMLElement>) => void;
  onNew: (date: string) => void;
  onComplete?: (task: ItemOut) => void;
}

function DayCell({date, shown, today, selectedDay, selected, looks, lines, more, liftedColour, forecast, calendars, now, timeZone, open, dropping, section, onSelectDay, onSelectItem, onPopover, onPress, onNew, onComplete}: DayCellProps) {
  const head = dayHead(date);
  // The bars' lanes above its first line stay empty here: the row draws them.
  const firstLine = lines[0]?.line ?? more?.line ?? 0;
  const out = monthOf(date) !== shown;
  const edges = monthEdges(date, today);
  const className = ['cell', out && 'out', isWeekend(date) && 'weekend', date === today && 'today', date < today && 'past', date === selectedDay && 'sel', dropping && 'drop', edges.top && 'edge-top', edges.right && 'edge-right', edges.now && 'edge-now'].filter(Boolean).join(' ');
  const wx = forecast ? weatherOf(forecast) : null;
  return (
    <div className={className} data-date={date} onClick={() => onSelectDay(date)} style={dropping ? {'--dc': liftedColour} as CSSProperties : undefined}>
      <div className="dhead">
        <span className={`dn${date === today ? ' today' : ''}${head.monthStart ? ' month' : ''}`}>{head.label}</span>
        {/* Under the pointer a day offers + to make an event on it. A click on the day only selects it. */}
        <button type="button" className="dadd" aria-label={`New event on ${dayTitle(date)}`} data-tip="New event · C"
          onPointerDown={event => event.stopPropagation()}
          onClick={event => {
            event.stopPropagation();
            onNew(date);
          }}><Icon name="add" size={14} /></button>
        {wx && <span className={`wx ${wx.tone}`} data-tip={wx.line}><span className="temps num"><span className="hi">{wx.high}</span> / {wx.low}</span><Icon name={wx.icon} size={16} /></span>}
      </div>
      {firstLine > 0 && <div className="lanes" aria-hidden="true" style={{height: lineTop(firstLine) - lineTop(0) - CELL.gap}} />}
      {lines.map(({item}) => (item.key.startsWith('slot:')
        ? <div key={item.key} className="ev slot" aria-hidden="true" style={{'--c': liftedColour} as CSSProperties} />
        : <Chip key={item.key} item={item} calendar={calendars.get(item.calendar_id)} selected={selected.has(item.key)} look={looks.get(item.key)} now={now} timeZone={timeZone}
          onSelect={(one, chip, additive) => onSelectItem(one, date, rectIn(chip, section.current!), additive)} onPress={(one, event) => onPress(one, date, event)} onComplete={onComplete} />
      ))}
      {more && (
        <button className={`more num${open ? ' open' : ''}`} aria-expanded={open} aria-label={`${more.count} more on ${dayTitle(date)}`} data-more={date}
          onClick={event => {
            event.stopPropagation();
            onSelectDay(date);
            onPopover(open ? null : date);
          }}>
          +{more.count}
          <FoldedDots items={more.items} calendars={calendars} />
        </button>
      )}
    </div>
  );
}

/**
 * What "+N" folds, without words: up to three 6 px dots, an event's
 * filled in its colour, a task's a ring in its project's.
 */
function FoldedDots({items, calendars}: {items: ItemOut[]; calendars: Map<number, CalendarOut>}) {
  const ring = useRingColour();
  return (
    <span className="more-dots" aria-hidden="true">
      {items.slice(0, 3).map(item => (item.kind === 'task'
        ? <span key={item.key} className="md task" style={ring(item.project)} />
        : <span key={item.key} className="md" style={{'--c': calendarColourVar(item.colour ?? calendars.get(item.calendar_id)?.colour, 'var(--cool)')} as CSSProperties} />))}
    </span>
  );
}

interface BarPieceProps {
  piece: BarPiece;
  selected: Set<string>;
  look: ChipLook | undefined;
  calendars: Map<number, CalendarOut>;
  now: number;
  timeZone: string;
  section: RefObject<HTMLElement | null>;
  onSelectItem: (item: ItemOut, date: string, rect: Rect, additive: boolean) => void;
  onPress: (item: ItemOut, date: string, event: ReactPointerEvent<HTMLElement>) => void;
  onComplete?: (task: ItemOut) => void;
}

/**
 * A bar's piece in its week row: one chip across its days, over the cells' borders. It is square and
 * without its edge mark where it carries on, and shows a timed event's start on its first day only.
 */
function BarPieceView({piece, selected, look, calendars, now, timeZone, section, onSelectItem, onPress, onComplete}: BarPieceProps) {
  const className = `mpiece${piece.before ? ' cont-l' : ''}${piece.after ? ' cont-r' : ''}`;
  return (
    <div className={className} data-date={piece.date}
      style={{left: `calc(${piece.from} * 100% / 7)`, width: `calc(${piece.to - piece.from + 1} * 100% / 7)`, top: lineTop(piece.lane)}}>
      <Chip item={piece.item} calendar={calendars.get(piece.item.calendar_id)} selected={selected.has(piece.item.key)} look={look} now={now} timeZone={timeZone}
        time={piece.first ? undefined : null}
        onSelect={(one, chip, additive) => onSelectItem(one, piece.date, rectIn(chip, section.current!), additive)} onPress={(one, event) => onPress(one, piece.date, event)} onComplete={onComplete} />
    </div>
  );
}
