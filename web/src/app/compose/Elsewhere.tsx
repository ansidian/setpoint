// The line under From when a recipient is only in another account's mail (the server's rule,
// server/src/domain/elsewhere.ts; its words, logic/composer.ts): "⚠ Maya is in your ● Personal
// mail · Switch to Personal", in `caution` with the outlined `warning` glyph. It blocks nothing;
// while it shows, Send asks first (Composer.tsx). It wraps rather than cutting a name or Switch.
//
// The server is asked as the recipients or From change. The line keeps what it showed until the
// answer comes, so it doesn't flicker, except that someone taken off leaves it at once. Send waits
// for the answer to the fields as they are before it decides.
import type {AccountOut, ElsewherePersonOut, Recipient} from '@setpoint/shared';
import {useEffect, useRef, useState} from 'react';
import {findElsewhere} from '../../api/drafts.ts';
import {elsewhereLine} from '../../logic/composer.ts';
import type {ElsewhereLine} from '../../logic/composer.ts';
import {Icon} from '../../ui/Icon.tsx';
import {dotStyle} from '../accounts.ts';

const keyOf = (accountId: number, addresses: string[]) => `${accountId}:${[...new Set(addresses.map(address => address.toLowerCase()))].sort().join(',')}`;

/**
 * The line for From's account and these recipients (null for none), and `settle`, which answers
 * the line for the fields as they are now once the server has. A failed ask counts as no one.
 */
export function useElsewhere(accountId: number | null, recipients: Recipient[]) {
  const addresses = recipients.map(one => one.address);
  const key = accountId === null ? null : keyOf(accountId, addresses);
  const [shown, setShown] = useState<ElsewherePersonOut[]>([]);
  // The ask for each key, the latest few, so Send and the line share one.
  const asks = useRef(new Map<string, Promise<ElsewherePersonOut[]>>());
  const ask = (account: number, list: string[]) => {
    const asked = keyOf(account, list);
    let answer = asks.current.get(asked);
    if (!answer) {
      // A failed ask counts as no one, and is asked again next time.
      answer = list.length ? findElsewhere(account, [...new Set(list.map(address => address.toLowerCase()))]).catch(() => {
        asks.current.delete(asked);
        return [];
      }) : Promise.resolve([]);
      asks.current.set(asked, answer);
      if (asks.current.size > 8) asks.current.delete(asks.current.keys().next().value!);
    }
    return answer;
  };
  useEffect(() => {
    if (accountId === null || key === null) return;
    let live = true;
    void ask(accountId, addresses).then(people => live && setShown(people));
    return () => {
      live = false;
    };
    // `key` stands for From's account and the addresses.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return {
    line: elsewhereLine(shown, recipients),
    // Switch: the line goes at once, before the server answers for the new From.
    clear: () => setShown([]),
    settle: async (account: number, now: Recipient[]): Promise<ElsewhereLine | null> => elsewhereLine(await ask(account, now.map(one => one.address)), now),
  };
}

/** The line itself: who, each account as its dot and label, and Switch when one account knows them all. */
export function ElsewhereRow({line, accounts, asks, onSwitch}: {
  line: ElsewhereLine;
  accounts: Map<number, AccountOut>;
  // Send is asking first: the line is marked as an asking field is.
  asks: boolean;
  onSwitch: (to: {account_id: number; address: string}) => void;
}) {
  const account = (id: number) => {
    const one = accounts.get(id);
    return <span className="cmp-elsewhere-account"><span className="dot sm" style={dotStyle(one?.colour)} />{one?.label}</span>;
  };
  const switchTo = line.switchTo;
  return (
    <div className={asks ? 'cmp-elsewhere asks' : 'cmp-elsewhere'} role="status">
      <span className="cmp-label"><Icon name="warning" size={16} /></span>
      <span className="cmp-elsewhere-text grow">
        {line.groups.map((group, index) => (
          <span key={group.account_id}>
            {index > 0 && ', '}{group.names}{index ? '' : group.many ? ' are' : ' is'} in your {account(group.account_id)} mail
          </span>
        ))}
        {switchTo && (
          <>
            <span className="cmp-elsewhere-sep" aria-hidden="true"> · </span>
            <button className="cmp-elsewhere-switch" type="button" onMouseDown={event => event.preventDefault()} onClick={() => onSwitch(switchTo)}>
              Switch to {accounts.get(switchTo.account_id)?.label}
            </button>
          </>
        )}
      </span>
    </div>
  );
}
