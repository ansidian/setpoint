// The sidebar's section on Calendar: the mini-month and the Calendars toggles. The mini-month has
// 26 px days, today a disc, the selected day `sub` or the week view's shown week, and ‹ › stepping.
// Each toggle is a 14 px checkbox in its calendar's colour, Todoist's too with no mark of its own.
// The toggles filter the grid and the agenda. A calendar's items fade out or in as it's toggled, and
// its name is `ink3` while it's off. A name listed twice carries its account after it.
import type {CalendarOut, ItemsOut} from '@setpoint/shared';
import {useMemo} from 'react';
import type {CSSProperties} from 'react';
import {timeZone} from '../../api/auth.ts';
import {useResource} from '../../api/client.ts';
import {CALENDARS_PATH, monthItemsPath, setCalendarVisible} from '../../api/items.ts';
import {addMonths, calendarLabel, dayMarks, itemsByDay, monthOf} from '../../logic/calendar.ts';
import {weekStart} from '../../logic/week.ts';
import {localDate} from '../../logic/format.ts';
import type {Route} from '../../logic/route.ts';
import {motion} from '../../tokens.ts';
import {colourVar, useAccounts} from '../accounts.ts';
import {useNow} from '../clock.ts';
import {showToast, toastFailure} from '../toast.ts';
import {navigate} from '../router.ts';
import {CalendarsSkeleton} from '../states/Skeletons.tsx';
import {useRingColour} from './Chip.tsx';
import {CalendarName, MiniMonth} from './Pickers.tsx';
import type {MiniMark} from './Pickers.tsx';
import {fadeCalendar, revealDay, stepMini, useCalendarView} from './view.ts';

// Hides waiting out their items' fade, by calendar.
const hiding = new Map<number, number>();
const entered = new Map<number, number>();

/**
 * Shows or hides a calendar so the page sees it go. Hidden, its items fade out over 120 ms before
 * it's hidden here and at the server. Shown, they fade back in over 180 ms.
 */
export function setVisible(calendar: Pick<CalendarOut, 'id' | 'name'>, visible: boolean): Promise<void> {
  window.clearTimeout(hiding.get(calendar.id));
  hiding.delete(calendar.id);
  window.clearTimeout(entered.get(calendar.id));
  const failed = toastFailure(`Failed to ${visible ? 'show' : 'hide'} ${calendar.name}`);
  if (visible) {
    fadeCalendar(calendar.id, 'entering');
    entered.set(calendar.id, window.setTimeout(() => fadeCalendar(calendar.id, null), motion.medium));
    return setCalendarVisible(calendar.id, true).catch(failed);
  }
  fadeCalendar(calendar.id, 'leaving');
  return new Promise(done => hiding.set(calendar.id, window.setTimeout(() => {
    hiding.delete(calendar.id);
    fadeCalendar(calendar.id, null);
    void setCalendarVisible(calendar.id, false).catch(failed).finally(done);
  }, motion.fast)));
}

/**
 * Show all, from a day whose items are only hidden: turns every hidden calendar back on, and
 * Undo in the toast turns the same ones off again.
 */
export function showHidden(calendars: CalendarOut[]) {
  const hidden = calendars.filter(calendar => calendar.listed && !calendar.visible);
  if (!hidden.length) return;
  const what = hidden.length === 1 ? hidden[0]!.name : `${hidden.length} calendars`;
  const show = (visible: boolean) => Promise.all(hidden.map(calendar => setCalendarVisible(calendar.id, visible)));
  showToast(`Showed ${what}`, {label: 'Undo', run: () => void show(false).catch(toastFailure(`Failed to hide ${what}`))});
  hidden.forEach(calendar => {
    fadeCalendar(calendar.id, 'entering');
    entered.set(calendar.id, window.setTimeout(() => fadeCalendar(calendar.id, null), motion.medium));
  });
  void show(true).catch(toastFailure(`Failed to show ${what}`));
}

const NO_ITEMS: ItemsOut['items'] = [];

/**
 * The mini month's marks by day: the shown month's and the days of the months either side it
 * shows, from the calendars shown on the grid. An event takes its colour (its own, else its
 * calendar's), a task its project's; a birthday's cake is always red.
 */
function useMiniMarks(month: string, calendars: CalendarOut[] | undefined): Map<string, MiniMark[]> {
  const before = useResource<ItemsOut>(monthItemsPath(addMonths(month, -1))).data;
  const shown = useResource<ItemsOut>(monthItemsPath(month)).data;
  const after = useResource<ItemsOut>(monthItemsPath(addMonths(month, 1))).data;
  const ring = useRingColour();
  const zone = timeZone();
  const byDay = useMemo(() => itemsByDay([before, shown, after].flatMap(one => one?.items ?? NO_ITEMS), calendars, zone), [before, shown, after, calendars, zone]);
  const colours = new Map(calendars?.map(calendar => [calendar.id, calendar.colour]));
  const marks = new Map<string, MiniMark[]>();
  for (const [date, list] of byDay) {
    marks.set(date, dayMarks(list).map(({item, mark}) => ({
      key: item.key, mark,
      style: mark === 'task' ? ring(item.project) : mark === 'birthday' ? undefined : {'--c': colourVar(item.colour ?? colours.get(item.calendar_id) ?? 'cool')} as CSSProperties,
    })));
  }
  return marks;
}

export function CalendarSidebar({route}: {route: Extract<Route, {page: 'calendar'}>}) {
  const now = useNow();
  const today = localDate(now, timeZone());
  const view = useCalendarView();
  const {data: allCalendars} = useResource<CalendarOut[]>(CALENDARS_PATH);
  // A calendar switched off in Settings › Calendar isn't listed here at all.
  const calendars = allCalendars?.filter(calendar => calendar.listed);
  const {list: accounts} = useAccounts();
  const month = view.mini ?? monthOf(route.date ?? today);
  const selected = view.selected ?? route.date ?? today;
  const marks = useMiniMarks(month, allCalendars);

  const pick = (date: string) => {
    navigate({page: 'calendar', date, item: null, at: null});
    revealDay(date);
  };

  return (
    <>
      <div className="sb-sec">
        <MiniMonth headClass="sb-label" month={month} today={today} value={selected} week={route.view === 'week' ? view.week ?? weekStart(selected) : null} marks={marks} onMonth={stepMini} onPick={pick} />
      </div>

      <div className="sb-sec">
        <div className="sb-label">Calendars</div>
        {!calendars && <CalendarsSkeleton />}
        {calendars?.map(calendar => (
          <button key={calendar.id} className="calrow" aria-pressed={calendar.visible}
            style={{'--c': colourVar(calendar.colour ?? 'ink2')} as CSSProperties}
            onClick={() => void setVisible(calendar, !calendar.visible)}>
            <span className={calendar.visible ? 'chk' : 'chk off'} />
            <span className="grow ell"><CalendarName label={calendarLabel(calendar, calendars, accounts)} /></span>
          </button>
        ))}
      </div>
    </>
  );
}
