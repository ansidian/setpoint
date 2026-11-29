// The mark that Setpoint will send a push for an item, a reminder or Time to Leave: a 5 px dot at
// the right end of its chip or line, in its text colour, quieter. On a chip the title shortens
// before the dot does, and the dot is left out where there's no room for both (calendar.css's
// `.pushed`). The detail has the bell instead.
import type {ItemOut} from '@setpoint/shared';
import type {ReactNode} from 'react';

/** The dot alone, for a line whose title has room of its own. */
export function PushDot({item}: {item: Pick<ItemOut, 'push'>}) {
  return item.push ? <span className="push-dot" aria-hidden="true" /> : null;
}

/** A chip's title with the dot after it, on one line. Without a push, the title as it is. */
export function Pushed({item, className, children}: {item: Pick<ItemOut, 'push'>; className?: string; children: ReactNode}) {
  if (!item.push) return className ? <span className={className}>{children}</span> : <>{children}</>;
  return (
    <span className={`pushed${className ? ` ${className}` : ''}`}>
      <span className="pushed-tx">{children}</span>
      <span className="push-dot" aria-hidden="true" />
    </span>
  );
}
