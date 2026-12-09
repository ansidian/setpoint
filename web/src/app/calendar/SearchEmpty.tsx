// Calendar search with nothing shown to match, on the computer and the phone: the empty views'
// hero (EmptyView.tsx), a calendar page under a magnifier, "No events or tasks match" over the
// search's chips and words, each removable. When the Calendars menu hides matches, "3 hidden" is
// its button, which opens them: the hero then gives way to the open line at the top and its rows,
// read as the results, and folding the line brings it back.
import {hiddenLine} from '../../logic/search.ts';
import {Art} from '../EmptyView.tsx';
import type {Stroke} from '../EmptyView.tsx';
import {QueryParts} from '../search/Search.tsx';
import type {CalendarSearch} from '../search/state.ts';

// A month's page, its rings and a few days, under a magnifier whose handle is in `cool`.
const SEARCH_DRAWING: Stroke[] = [
  {d: 'M38 24 H106 a4 4 0 0 1 4 4 V96 a4 4 0 0 1 -4 4 H38 a4 4 0 0 1 -4 -4 V28 a4 4 0 0 1 4 -4 Z', solid: true},
  {d: 'M34 40 H110'},
  {d: 'M54 17 V31 M90 17 V31'},
  {d: 'M46 54 H54 M62 54 H70 M78 54 H86 M94 54 H102 M46 68 H54 M62 68 H70 M78 68 H86 M46 82 H54 M62 82 H70'},
  {d: 'M108 60 a18 18 0 1 1 0 36 a18 18 0 1 1 0 -36 Z', solid: true},
  {d: 'M121 91 L136 106', accent: true},
];

export function SearchEmpty({search, tip}: {search: CalendarSearch; tip?: string | null}) {
  const hidden = search.out?.hidden ?? 0;
  return (
    <div className="view-empty cs-empty">
      <div className="ve-block">
        <Art strokes={SEARCH_DRAWING} />
        <p className="ve-head">No events or tasks match</p>
        <div className="ve-parts no-results"><QueryParts search={search} /></div>
        {hidden > 0 && <button className="btn ghost sm" type="button" data-tip={tip ?? undefined} onClick={search.hidden.toggle}>{hiddenLine(hidden)}</button>}
      </div>
    </div>
  );
}
