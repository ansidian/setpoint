// The rules of Alfred's tabs (app/search/alfred.ts): which tab a question goes to, which tab is
// selected after one closes, and how this device's tabs follow the server's list. There's at most
// one empty tab (nothing asked in it yet): New chat goes to it when it's open. A tab is a chat
// open in Alfred's window. The server keeps the chats open as tabs, so every device shows the same;
// a new chat is a tab on the device that asked it until its first answer is kept.

/**
 * A tab as these rules see it: its key on this device, its chat (none before its first answer), the
 * email it's about, and whether it's empty (nothing asked in it yet).
 */
export interface TabRef {
  key: string;
  conversation: number | null;
  email: number | null;
  empty: boolean;
}

/**
 * Where a question is asked from: a question asked anew (Inbox search, ⌘K), New chat (+, the phone's
 * menu and button: an empty tab), or Ask about this email.
 */
export type TabAsk = {kind: 'new'} | {kind: 'blank'} | {kind: 'email'; id: number};

/**
 * The open tab a question goes to, or null for a new one. Ask about this email goes to the tab
 * already about that email, the last opened when there are several. New chat goes to the empty tab
 * when one is open, so there's only ever one. A question asked anew opens a new tab.
 */
export function tabFor(tabs: readonly TabRef[], ask: TabAsk): string | null {
  if (ask.kind === 'email') return tabs.findLast(tab => tab.email === ask.id)?.key ?? null;
  if (ask.kind === 'blank') return tabs.findLast(tab => tab.empty && tab.email === null)?.key ?? null;
  return null;
}

/**
 * The tab selected once `closed` closes: the same one if another closed, else its neighbour to the
 * right, else to the left, else none.
 */
export function selectedAfterClose(order: readonly string[], closed: string, selected: string | null): string | null {
  if (selected !== closed && selected !== null && order.includes(selected)) return selected;
  const at = order.indexOf(closed);
  if (at < 0) return selected;
  return order[at + 1] ?? order[at - 1] ?? null;
}

/** What this device knows on its way to the server: chats it opened or closed that the server's list doesn't say yet. */
export interface TabsInFlight {
  opening: ReadonlySet<number>;
  closing: ReadonlySet<number>;
}

/**
 * This device's tabs after the server's list (its chats, in the order opened): the server's tabs
 * first, in its order, then this device's own still waiting. A chat this device closed stays out until
 * the server's list drops it, and one it opened stays in until the list has it. A tab whose chat the
 * server no longer lists was closed elsewhere (or archived, or deleted), and goes. A new chat not yet
 * answered stays: it's this device's alone. Each tab is the one this device had for that chat (by
 * key), or a new one (`key` null). Also says which waiting opens and closes the list has now settled.
 */
export function followServer(local: readonly TabRef[], server: readonly {conversation: number; email: number | null}[], flight: TabsInFlight): {
  tabs: (Omit<TabRef, 'key'> & {key: string | null})[];
  opened: number[];
  closed: number[];
} {
  const listed = new Set(server.map(tab => tab.conversation));
  const byConversation = new Map(local.filter(tab => tab.conversation !== null).map(tab => [tab.conversation!, tab]));
  const tabs: (Omit<TabRef, 'key'> & {key: string | null})[] = [];
  for (const one of server) {
    if (flight.closing.has(one.conversation)) continue;
    tabs.push({key: byConversation.get(one.conversation)?.key ?? null, conversation: one.conversation, email: one.email, empty: false});
  }
  for (const tab of local) {
    if (tab.conversation === null || (flight.opening.has(tab.conversation) && !listed.has(tab.conversation))) tabs.push(tab);
  }
  return {
    tabs,
    opened: [...flight.opening].filter(id => listed.has(id)),
    closed: [...flight.closing].filter(id => !listed.has(id)),
  };
}

/**
 * The tab selected after the tabs change under this device: the one it had if still open, else the
 * neighbour of where it was, else the one this device remembered (a reload), else the last.
 */
export function selectedAfterChange(before: readonly string[], after: readonly string[], selected: string | null, remembered: string | null): string | null {
  if (selected !== null && after.includes(selected)) return selected;
  if (selected !== null && before.includes(selected)) {
    const at = before.indexOf(selected);
    const right = before.slice(at + 1).find(key => after.includes(key));
    const left = before.slice(0, at).findLast(key => after.includes(key));
    const next = right ?? left;
    if (next !== undefined) return next;
  }
  if (remembered !== null && after.includes(remembered)) return remembered;
  return after.at(-1) ?? null;
}
