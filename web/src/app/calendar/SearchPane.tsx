// Calendar search's results in the right pane, in place of the day's agenda. It shows the one-line
// hint before typing. Then it shows the results line, Upcoming and Past, each row as the agenda
// draws it plus why it matched (`ink3`, matches highlighted), 50 at a time with Show more. It also
// has the no-results hero (SearchEmpty.tsx), with each chip removable, and under it all the "3 hidden" line, whose
// click opens the matches the Calendars menu hides below it, drawn as the others. The rules are logic/search.ts's and the state
// is search/state.ts's. CalendarPage selects what's clicked.
import type {CalendarOut, CalendarSearchResultOut} from '@setpoint/shared';
import {Fragment} from 'react';
import type {CSSProperties} from 'react';
import {CALENDAR_SEARCH_HINT, calendarResultGroups, calendarResultLine, hiddenLine, hiddenTip, resultDay, resultsLine, segments, shownCalendarReasons} from '../../logic/search.ts';
import {Icon, TaskGlyph} from '../../ui/Icon.tsx';
import {calendarColourVar} from '../calendarColour.ts';
import {useRingColour} from './Chip.tsx';
import {Marked} from '../search/Search.tsx';
import {SearchEmpty} from './SearchEmpty.tsx';
import type {CalendarSearch} from '../search/state.ts';
import '../search/search.css';

interface SearchPaneProps {
  search: CalendarSearch;
  calendars: Map<number, CalendarOut>;
  selected: Set<string>;
  today: string;
  timeZone: string;
  onSelect: (result: CalendarSearchResultOut) => void;
}

export function SearchPane({search, calendars, selected, today, timeZone, onSelect}: SearchPaneProps) {
  const {out, results, hidden} = search;
  const rows = {calendars, selected, today, timeZone, onSelect};
  return (
    <section className="rpane cal-search" aria-label="Search results">
      <div className="rp-scroll">
        {!search.active && <div className="cs-hint">{CALENDAR_SEARCH_HINT}</div>}
        {search.error && <div className="bar muted failing"><Icon name="warning" size={16} />{search.error}</div>}
        {search.active && out && out.total > 0 && <div className="bar muted"><span className="num">{resultsLine(out).join(' · ')}</span></div>}
        {search.active && <Groups results={results} {...rows} />}
        {search.active && out && out.next_offset !== null && <button className="cs-more" type="button" onClick={search.loadMore}>Show more</button>}
        {/* Nothing shown to match is the hero. Its hidden ones opened read as the results, under their line. */}
        {search.active && out && out.total === 0 && !hidden.open && <SearchEmpty search={search} tip={hiddenTip(out.hidden_in)} />}
        {/* The matches the Calendars menu hides, folded behind their line. */}
        {search.active && out && out.hidden > 0 && (out.total > 0 || hidden.open) && (
          <>
            <button type="button" className={['mentions', 'left-out', !hidden.open && 'collapsed'].filter(Boolean).join(' ')} aria-expanded={hidden.open}
              data-tip={hiddenTip(out.hidden_in) ?? undefined} onClick={hidden.toggle}>
              <span className="num">{hiddenLine(out.hidden)}</span>
              <span className="chev"><Icon name="expand_more" /></span>
            </button>
            {hidden.open && <Groups results={hidden.results} {...rows} />}
            {hidden.open && hidden.next_offset !== null && <button className="cs-more" type="button" onClick={hidden.loadMore}>Show more</button>}
          </>
        )}
      </div>
    </section>
  );
}

/** Results under Upcoming, then Past. */
function Groups({results, calendars, selected, ...props}: Omit<SearchPaneProps, 'search'> & {results: CalendarSearchResultOut[]}) {
  return calendarResultGroups(results).map(group => (
    <Fragment key={group.heading}>
      <div className="ag-day">{group.heading}</div>
      {group.results.map(result => (
        <ResultRow key={result.item.key} result={result} calendar={calendars.get(result.item.calendar_id)} selected={selected.has(result.item.key)} {...props} />
      ))}
    </Fragment>
  ));
}

interface ResultRowProps {
  result: CalendarSearchResultOut;
  calendar: CalendarOut | undefined;
  selected: boolean;
  today: string;
  timeZone: string;
  onSelect: (result: CalendarSearchResultOut) => void;
}

function ResultRow({result, calendar, selected, today, timeZone, onSelect}: ResultRowProps) {
  const {item} = result;
  const ring = useRingColour();
  const {day, year} = resultDay(result.date, today);
  const task = item.kind === 'task';
  // One line, cut with an ellipsis and whole in its title, so the calendar never sits alone on a second.
  const line = calendarResultLine(result, calendar?.name, timeZone);
  const reasons = shownCalendarReasons(result);
  return (
    <a className={`ag-item cs-result${task ? ' ag-task' : ''}${task && item.done ? ' done' : ''}${selected ? ' sel' : ''}`} href="#" data-key={item.key}
      style={{'--c': calendarColourVar(item.colour ?? calendar?.colour, 'var(--cool)')} as CSSProperties}
      onClick={click => {
        click.preventDefault();
        onSelect(result);
      }}>
      <span className="when num">{day}{year && <span className="year">{year}</span>}</span>
      {task ? <span className="check">{item.done ? <TaskGlyph done size={15} /> : <span className="ring" style={ring(item.project)} />}</span> : <span className="cbar" />}
      <span className="grow">
        <span className="title"><Marked parts={segments(item.title, result.highlights)} /></span>
        <span className="ink3 num line ell" data-tip={line}>{line}</span>
        {/* Only what the row doesn't already show. */}
        {reasons.length > 0 && (
          <span className="why">
            {reasons.map((reason, index) => (
              <Fragment key={`${reason.field}:${reason.value}`}>
                {index > 0 && <span>·</span>}
                <span>{reason.key} <b><Marked parts={segments(reason.value, reason.runs)} /></b></span>
              </Fragment>
            ))}
          </span>
        )}
      </span>
      {item.recurring && <span className="repeat"><Icon name="repeat" size={16} /></span>}
    </a>
  );
}
