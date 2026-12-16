// Whether a message goes from the account its recipients know. Each account has a circle: everyone
// it has sent to (To or Cc of its sent mail) and everyone whose mail to it was triaged as People,
// read from the mail Setpoint holds (src/sending/people.ts reads the same for suggestions). A
// recipient is elsewhere when another account's circle holds them and the From account's doesn't.
// Someone in both, or in none (a first email), is not. The user's own addresses are never anyone's,
// and an alias counts as its account. Addresses compare whatever their case.
//
// Each account that knows them comes with the address to switch From to: the one it last sent to
// them from, else its first address.
import type {ElsewhereAccountOut, ElsewherePersonOut} from '@setpoint/shared';

/** An email as the circles read it. */
export interface Mail {
  account: number;
  sent: boolean;
  // Mail in, triaged as People: its sender joins the account's circle.
  people: boolean;
  trashed: boolean;
  // The sender's address: the user's own, for sent mail.
  from: string;
  // To and Cc.
  to: string[];
  at: string;
}

/** A recipient another account knows and From's doesn't, with each account that knows them. */
export type Elsewhere = ElsewherePersonOut;

/** Who an account knows: by address, the address it last sent to them from (null if only heard from), and when. */
type Circle = Map<string, {from: string | null; at: string}>;

const lower = (address: string) => address.trim().toLowerCase();

function circles(mail: Mail[], accounts: Map<number, string[]>, own: Set<string>): Map<number, Circle> {
  const out = new Map<number, Circle>([...accounts.keys()].map(id => [id, new Map()]));
  for (const one of mail) {
    const circle = out.get(one.account);
    if (!circle || one.trashed) continue;
    if (one.sent) {
      for (const address of one.to.map(lower)) {
        if (!address || own.has(address)) continue;
        const known = circle.get(address);
        if (!known || known.from === null || one.at > known.at) circle.set(address, {from: lower(one.from), at: one.at});
      }
    } else if (one.people) {
      const address = lower(one.from);
      if (address && !own.has(address) && !circle.has(address)) circle.set(address, {from: null, at: one.at});
    }
  }
  return out;
}

/**
 * The recipients elsewhere, each once, in the order given, with the accounts that know them in
 * `accounts`' order. `accounts` holds each account's addresses, its own first.
 */
export function elsewhere({from, recipients, mail, accounts}: {
  from: number;
  recipients: string[];
  mail: Mail[];
  accounts: Map<number, string[]>;
}): Elsewhere[] {
  const addresses = new Map([...accounts].map(([id, list]) => [id, list.map(lower)]));
  const own = new Set([...addresses.values()].flat());
  const known = circles(mail, addresses, own);
  const mine = known.get(from) ?? new Map();
  const out: Elsewhere[] = [];
  for (const address of new Set(recipients.map(lower))) {
    if (own.has(address) || mine.has(address)) continue;
    const others: ElsewhereAccountOut[] = [];
    for (const [id, circle] of known) {
      const seen = id === from ? undefined : circle.get(address);
      if (!seen) continue;
      const list = addresses.get(id)!;
      others.push({account_id: id, address: seen.from && list.includes(seen.from) ? seen.from : list[0]!});
    }
    if (others.length) out.push({address, accounts: others});
  }
  return out;
}
