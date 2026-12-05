// Alfred's Answer card (board 07): one or two lines with their bold
// runs, the sources (email rows that open in the reading pane, then the events and tasks it rests
// on, each opening the floating detail's card beside the answer, as a Today line does, so the answer
// stays: Edit and Open in Calendar go there), then the job applications (their rows open them on
// Jobs), each follow-up turn below the last, and a follow-up field.
// "Couldn't find that in your mail or calendar" says what it searched. A failure shows the
// server's words and puts the question back in the field. With no key, the card says so as it opens,
// and "Settings › AI" in any of its lines opens Settings there. While a question waits the card
// shows Alfred's trail as he takes it. Each step done (the search it ran, the email it read) sits
// above what it's doing now, which shimmers. A tool whose row in Settings › Alfred is Ask pauses
// him: in place of what he's doing, a line says what he wants to do, with Allow and Deny. Two bars
// hold the answer's place until his words come (not while he's paused), which then show as he
// writes them. The follow-up field is dimmed until the answer is in, and Stop
// takes the place of its ↵: the answer stops where it is. Then the trail folds away and the answer
// fades up. A stopped turn keeps its trail and the words written, and says Stopped.
// A long list of sources shows its first five and Show all. Proposals in an answer show as the
// proposal chip, a draft he wrote as its card (DraftCard.tsx), a check-in he set up as its card (CheckInCard.tsx), a registered module's fixes (Jobs') one at a time, each a chip with its evidence emails, and his proposals to change a mail conversation, each a chip with Apply (MailChip.tsx).
// When the latest answer asks which of a few things the user means, its choices follow it as buttons,
// each sending its words as the next message; they go once any reply is sent, and an archived chat shows none. While the thread is read back after a reload, a skeleton holds its place and the
// field is dimmed. In Alfred's window the card has no header of its own: the window's title bar,
// with its tabs, is it (AlfredWindow.tsx). On the phone an item's row opens its detail on the Agenda instead, and the follow-up
// field takes the keys only when tapped, so no keyboard rises on its own. In the phone's sheet the
// sheet's top bar is the card's header. On Alfred's page (`pane`) the card is the chat's pane: no
// header of its own (the page's tools and name lead it, `pane.head`), every question shows, a run
// chat's saved context leads its turns (`pane.lead`), each run's turn says when it ran in place of
// its question (`pane.ranLine`), a line can sit after a turn (where a check-in ran), and the field
// is pinned in a foot under the turns. An archived chat's field is disabled.
import type {AccountOut, AiOut, AnswerApplicationOut, AnswerItemOut, AnswerSourceOut, CalendarOut, ItemOut, ItemsOut} from '@setpoint/shared';
import {Fragment, useEffect, useRef, useState} from 'react';
import type {Dispatch, ReactNode, SetStateAction} from 'react';
import {motion} from '../../tokens.ts';
import {useResource} from '../../api/client.ts';
import {CALENDARS_PATH, completeItem, itemPath, itemsPath} from '../../api/items.ts';
import {alfredFixActed, alfredMailActed} from '../../api/search.ts';
import type {ShownFix} from '../../api/search.ts';
import {AI_PATH} from '../../api/settings.ts';
import {addDays, age, fullTimestamp} from '../../logic/format.ts';
import type {Route} from '../../logic/route.ts';
import {alfredStepDone, alfredStepLine, answerItemWhen, answerSegments, searchedLine, offersReminder, replacedTurns, shownChoices, shownProposals, shownSources, showsQuestion} from '../../logic/search.ts';
import type {AskStep} from '@setpoint/shared';
import {Icon} from '../../ui/Icon.tsx';
import {ItemCard} from '../calendar/detail/ItemCard.tsx';
import {rectIn} from '../calendar/geometry.ts';
import {usePhone} from '../Phone.tsx';
import {navigate} from '../router.ts';
import {showToast, toastFailure} from '../toast.ts';
import {foldAway} from '../fold.ts';
import {Bar, Sk} from '../states/Loading.tsx';
import {ThreadSkeleton} from '../states/Skeletons.tsx';
import {openSettings} from '../settings/store.ts';
import {actedKey, markActed, remindInstead, useActed, useReminded} from './acted.ts';
import {CheckInCard} from './CheckInCard.tsx';
import {DraftCard} from './DraftCard.tsx';
import {FixSteps} from './FixSteps.tsx';
import {ProposalChip} from './ProposalChip.tsx';
import {MailChip} from './MailChip.tsx';
import {ActionLine} from './ActionLine.tsx';
import {FindsChat, registerFold, useFind, useFindMark} from './find.ts';
import {countFinds} from '../../logic/find.ts';
import {Account} from './Search.tsx';
import type {Alfred} from './state.ts';

/** The chat's pane on Alfred's page: what leads it, a run chat's context, and the lines after turns. */
export interface ChatPaneParts {
  head: ReactNode;
  // A run chat's saved context, before its turns, and the line said in place of a run turn's
  // question (null for a turn the user asked).
  lead?: ReactNode;
  ranLine?: (turnId: number) => ReactNode | null;
  // Said after a turn (by its id): where a check-in ran.
  after?: (turnId: number | null) => ReactNode;
}

export function AnswerCard({alfred, scoped, openId, accounts, now, timeZone, windowed = false, sheet = false, pane, focusField = false, onItem, onOpen}: {
  alfred: Alfred;
  // Ask about this email: the card is about one email, and shows every question.
  scoped: boolean;
  openId: number | null;
  accounts: Map<number, AccountOut>;
  now: number;
  timeZone: string;
  // In Alfred's window, over another page: no header of its own (the window's title bar is it), every
  // question shows (the search field isn't there), and the field takes the keys only while they're
  // already in the card.
  windowed?: boolean;
  // In the phone's sheet: no header of its own (the sheet's top bar is it), and every question shows.
  sheet?: boolean;
  // On Alfred's page: the chat's pane.
  pane?: ChatPaneParts;
  // The phone's sheet opened on a new thread by a tap: the field takes the keys at once, so the keyboard rises.
  focusField?: boolean;
  // On the phone, an item's row: its detail on the Agenda (by default, there at once).
  onItem?: (item: AnswerItemOut) => void;
  onOpen: (id: number) => void;
}) {
  const phone = usePhone();
  // On Alfred's page find reads the chat (search/find.ts): its parts are marked for it.
  const mark = pane ? '' : undefined;
  const openOnAgenda = onItem ?? (phone ? (item: AnswerItemOut) => navigate(answerItemRoute(item)) : null);
  const [draft, setDraft] = useState('');
  // The fix on screen, the one last shown: a follow-up says it's the one meant.
  const [viewing, setViewing] = useState<ShownFix | null>(null);
  // The turns whose every source shows.
  const [allSources, setAllSources] = useState<ReadonlySet<number>>(new Set());
  // The item whose card is open, by its turn and key, and whether a cited row or an action's line opened it.
  const [openItem, setOpenItem] = useState<{turn: number; item: AnswerItemOut; from: 'src' | 'act'} | null>(null);
  const isOpen = (turn: number, item: AnswerItemOut, from: 'src' | 'act') => openItem?.turn === turn && openItem.item.key === item.key && openItem.from === from;
  const toggleItem = (turn: number, item: AnswerItemOut, from: 'src' | 'act') =>
    (openOnAgenda ? openOnAgenda(item) : setOpenItem(open => (open?.turn === turn && open.item.key === item.key && open.from === from ? null : {turn, item, from})));
  const field = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLDivElement>(null);
  // Closed (× or Esc), it folds away (app/fold.ts).
  const close = () => {
    foldAway(card.current);
    alfred.close();
  };
  const {turns, waiting, error, failed} = alfred;
  // Each turn's proposals still standing: a later one replaces an earlier one not created or saved.
  const acted = useActed();
  const reminded = useReminded();
  const shown = shownProposals(turns, acted);
  // A turn whose card a later one replaced: its line is past, so it's muted.
  const replaced = replacedTurns(turns, acted);
  const {data: ai} = useResource<AiOut>(AI_PATH);
  // The field takes the keys when the card opens and after each answer.
  useEffect(() => {
    if (waiting !== null || phone || alfred.readOnly || ((windowed || pane) && !card.current?.contains(document.activeElement))) return;
    field.current?.focus();
  }, [turns.length, waiting, windowed, phone, pane, alfred.readOnly]);
  // A question that failed comes back to the field, to ask again once fixed.
  const [restored, setRestored] = useState<string | null>(null);
  if (failed !== restored) {
    setRestored(failed);
    if (failed && !draft) setDraft(failed);
  }
  const asking = waiting !== null;
  // The trail of the question just answered, folding away over 180 ms as its answer lands.
  // Whether his words had begun to show for it: then the answer takes their place as it is, not fading up again.
  const wrote = asking && Boolean(alfred.words);
  const [was, setWas] = useState({asking, turns: turns.length, wrote});
  const [folding, setFolding] = useState<AskStep[] | null>(null);
  const [steady, setSteady] = useState<number | null>(null);
  if (was.asking !== asking || was.turns !== turns.length || (wrote && !was.wrote)) {
    setWas({asking, turns: turns.length, wrote: asking && (was.wrote || wrote)});
    const landed = was.asking && !asking && turns.length > was.turns ? turns.at(-1)! : null;
    // A stopped turn keeps its trail, so it doesn't fold.
    if (landed && !landed.stopped) setFolding(alfred.trail);
    if (landed && was.wrote) setSteady(landed.turn_id);
  }
  useEffect(() => {
    if (!folding) return;
    const timer = window.setTimeout(() => setFolding(null), motion.medium);
    return () => window.clearTimeout(timer);
  }, [folding]);
  // An email it rests on: opens in the reading pane.
  const sourceRow = (source: AnswerSourceOut) => (
    <button key={source.message_id} type="button" className={source.message_id === openId ? 'src open' : 'src'} data-id={source.message_id} onClick={() => onOpen(source.message_id)}>
      <span className="line">
        <span className="who" data-find={mark}>{source.organisation ?? source.from_name}</span>
        <span className="grow ell" data-find={mark}>{source.subject}</span>
        {source.pinned && <span className="pin" role="img" aria-label="Pinned" data-tip="Pinned"><Icon name="keep" size={16} /></span>}
      </span>
      <span className="ac" data-tip={accounts.get(source.account_id)?.label}><Account account={accounts.get(source.account_id)} /></span>
      <span className="age num" data-tip={fullTimestamp(source.received_at, timeZone)}>{age(source.received_at, now, timeZone)}</span>
    </button>
  );
  const finished = (trail: AskStep[], current: AskStep | null) => (current ? trail.slice(0, -1) : trail);
  const noKey = ai && !ai.keys.anthropic ? 'Alfred needs an Anthropic key in Settings › AI.' : null;
  const loading = alfred.loading === true;
  const failure = error ?? (turns.length || asking || loading ? null : noKey);
  const readOnly = alfred.readOnly === true;
  const every = scoped || windowed || sheet || pane !== undefined;
  const fieldRow = (
    <label className={asking || loading ? 'field asking' : readOnly ? 'field read-only' : 'field'}>
      <input ref={field} className="grow" aria-label="Ask a follow-up" autoFocus={focusField} disabled={readOnly}
        placeholder={readOnly ? 'Archived, read-only' : turns.length || asking || loading ? 'Ask a follow-up…' : scoped ? 'Ask about this email…' : 'Ask about your mail or calendar…'}
        value={draft} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            // On the page Esc leaves the field (a second leaves the chat); elsewhere it closes the card.
            if (pane) {
              event.preventDefault();
              event.currentTarget.blur();
              return;
            }
            event.stopPropagation();
            close();
          } else if (event.key === 'Enter' && !asking && !loading && draft.trim()) {
            event.preventDefault();
            alfred.ask(draft, viewing);
            setDraft('');
          }
        }} />
      {asking && alfred.stop ? (
        <button className="stop" type="button" aria-label="Stop" data-tip="Stop" disabled={alfred.stopping}
          onMouseDown={event => event.preventDefault()} onClick={alfred.stop}><Icon name="stop-fill" size={16} /></button>
      ) : !readOnly && <span className="kbd">↵</span>}
    </label>
  );
  const ranLines = turns.map(turn => pane?.ranLine?.(turn.turn_id) ?? null);
  const body = (
    <>
        {pane?.lead}
        {pane?.after?.(null)}
        {turns.map((turn, index) => (
          <Fragment key={turn.turn_id}>
            {index > 0 && <div className="turn-sep" />}
            {ranLines[index] ?? (showsQuestion(index, every) && <div className="q" data-find={mark}>{turn.question}</div>)}
            {folding && index === turns.length - 1 && <Trail steps={folding} folding />}
            {turn.stopped ? (
              <>
                <Trail steps={turn.trail} />
                {turn.answer && <p className={steady === turn.turn_id ? 'ans steady' : 'ans'} data-find={mark}>{turn.answer}</p>}
                <div className="stopped"><Icon name="stop-fill" size={14} />Stopped</div>
              </>
            ) : turn.failed ? (
              // Kept for what he did before it failed: that shows below.
              <div className="stopped"><Icon name="error" size={14} />Didn’t finish</div>
            ) : turn.answer ? <p className={['ans', replaced[index] && 'replaced', steady === turn.turn_id && 'steady'].filter(Boolean).join(' ')} data-find={mark}><Bold text={turn} /></p> : (
              <div className="ans-none">
                <p className="ans" data-find={mark}>Couldn’t find that in your mail or calendar</p>
                {searchedLine(turn.searched) && <span className="searched">{searchedLine(turn.searched)}</span>}
              </div>
            )}
            {(turn.sources.length > 0 || turn.items.length > 0 || turn.applications.length > 0) && (
              <div className="srcs">
                {shownSources(turn.sources, allSources.has(turn.turn_id)).shown.map(source => sourceRow(source))}
                {pane && (
                  <FoldedSources turnId={turn.turn_id} folded={turn.sources.slice(shownSources(turn.sources, false).shown.length)} open={allSources.has(turn.turn_id)} setShown={setAllSources} />
                )}
                <MoreSources more={shownSources(turn.sources, allSources.has(turn.turn_id)).more} onToggle={() => setAllSources(current => {
                  const next = new Set(current);
                  if (!next.delete(turn.turn_id)) next.add(turn.turn_id);
                  return next;
                })} />
                {turn.items.map(item => (
                  <button key={item.key} type="button" data-key={item.key} data-turn={turn.turn_id} aria-haspopup={openOnAgenda ? undefined : 'dialog'}
                    className={isOpen(turn.turn_id, item, 'src') ? 'src item open' : 'src item'}
                    aria-expanded={openOnAgenda ? undefined : isOpen(turn.turn_id, item, 'src')}
                    onClick={() => toggleItem(turn.turn_id, item, 'src')}>
                    <span className="line">
                      <Icon name={item.kind === 'task' ? 'task_alt' : 'event'} size={16} />
                      <span className="grow ell" data-find={mark}>{item.title}</span>
                    </span>
                    <span className="when num">{answerItemWhen(item, now, timeZone)}</span>
                  </button>
                ))}
                {turn.applications.map(application => <ApplicationRow key={application.application_id} application={application} opens={!phone} />)}
              </div>
            )}
            {(turn.actions?.length ?? 0) > 0 && <div className="acts">{turn.actions!.map(action => (
              <ActionLine key={action.action_id} action={action} turn={turn.turn_id}
                open={'item' in action && Boolean(action.item) && isOpen(turn.turn_id, action.item!, 'act')} onOpen={item => toggleItem(turn.turn_id, item, 'act')} onOpenEmail={onOpen} />
            ))}</div>}
            {turn.proposals.map((proposal, at) => {
              const key = actedKey(turn.turn_id, at);
              // One set as a reminder instead shows the reminder in its place.
              const reminder = (proposal.reminder === undefined ? undefined : turn.check_ins?.[proposal.reminder]) ?? reminded.get(key);
              if (reminder) return <CheckInCard key={key} card={reminder} now={now} timeZone={timeZone} phone={phone} reminder />;
              if (!shown[index]!.some(one => one.index === at)) return null;
              // On the phone, a compact card whose Add opens the editor sheet.
              return (
                <ProposalChip key={key} proposal={proposal} now={now} timeZone={timeZone} phone={phone}
                  done={acted.has(key)} onActed={() => markActed(turn.turn_id, at)}
                  onRemind={offersReminder(proposal) ? input => remindInstead(turn.turn_id, at, input) : undefined} />
              );
            })}
            {turn.fixes.length > 0 && (
              <FixSteps fixes={turn.fixes} evidence={fix => (fix.evidence.length ? fix.evidence.map(source => sourceRow(source)) : null)}
                onActed={(index, applied) => void alfredFixActed(turn.turn_id, index, applied).catch(() => {})}
                onShown={index => setViewing({turn_id: turn.turn_id, index})} />
            )}
            {turn.mail?.map((one, at) => (
              <MailChip key={`mail:${turn.turn_id}:${at}`} proposal={one} phone={phone} done={one.acted === true}
                onActed={applied => void alfredMailActed(turn.turn_id, at, applied).catch(() => {})} />
            ))}
            {turn.drafts?.map(one => <DraftCard key={`${one.turn_id}:${one.index}`} draft={one} accounts={accounts} now={now} timeZone={timeZone} phone={phone} />)}
            {turn.check_ins?.filter(one => !turn.proposals.some(proposal => proposal.reminder === one.index)).map(one => <CheckInCard key={`${one.turn_id}:${one.index}`} card={one} now={now} timeZone={timeZone} phone={phone} />)}
            <Choices choices={shownChoices(turns, index, {waiting: asking || loading, readOnly})} onPress={choice => alfred.ask(choice, viewing, true)} />
            {pane?.after?.(turn.turn_id)}
          </Fragment>
        ))}
        {waiting !== null && (
          <>
            {turns.length > 0 && <div className="turn-sep" />}
            {showsQuestion(turns.length, every) && <div className="q" data-find={mark}>{waiting}</div>}
            {/* Once his words come, every step is done: what he's doing now is writing them. Paused, every step is done and he waits. */}
            {alfred.words || alfred.pause ? <Trail steps={alfred.trail} /> : (
              <Trail steps={finished(alfred.trail, alfred.step)}>
                <div className="waiting"><span className="spin"><Icon name="progress_activity" size={16} /></span><span className="now">{alfredStepLine(alfred.step, scoped)}</span></div>
              </Trail>
            )}
            {alfred.pause && (
              <div className="pause" role="group" aria-label="Alfred asks">
                <Icon name="back_hand" size={16} className="pause-g" />
                <span className="pause-line grow" data-find={mark}>{alfred.pause.line}</span>
                <span className="pause-acts">
                  <button type="button" className="btn sm" disabled={alfred.pauseAnswering || alfred.stopping} onClick={() => alfred.answerPause?.(true)}>Allow</button>
                  <button type="button" className="btn quiet sm" disabled={alfred.pauseAnswering || alfred.stopping} onClick={() => alfred.answerPause?.(false)}>Deny</button>
                </span>
              </div>
            )}
            {/* The answer's place, held until his words come (not while he waits at a pause). */}
            {alfred.words ? <p className="ans writing" data-find={mark}>{alfred.words}</p> : !alfred.pause && <Sk kind="answer" className="sk-answer on-sub"><Bar w="72%" h={10} /><Bar w="46%" h={10} /></Sk>}
          </>
        )}
        {loading && <ThreadSkeleton />}
        {openItem && <AnswerItemCard key={`${openItem.from}:${openItem.turn}:${openItem.item.key}`} turn={openItem.turn} cited={openItem.item} from={openItem.from} timeZone={timeZone} onClose={() => setOpenItem(null)} />}
        {failure && <div className="failed-line"><Icon name="error" size={16} /><span><SettingsLink text={failure} /></span></div>}
    </>
  );
  if (pane) {
    return (
      <FindsChat.Provider value>
        <div ref={card} className={asking ? 'card answer chat asking' : 'card answer chat'} aria-label="Alfred's chat">
          <div className="chat-scroll">
            {pane.head}
            <div className="card-b">{body}</div>
          </div>
          <div className="chat-foot">{fieldRow}</div>
        </div>
      </FindsChat.Provider>
    );
  }
  return (
    <div ref={card} className={asking ? 'card answer asking' : 'card answer'} aria-label="Alfred's answer">
      {sheet || windowed ? null : (
        <div className="card-h">
          <Icon name="auto_awesome" size={16} alfred />
          <span className="card-title">Alfred</span>
          <span className="grow" />
          <button className="ibtn sm" type="button" aria-label="Close answer" onClick={close}><Icon name="close" size={16} /></button>
        </div>
      )}
      <div className="card-b">
        {body}
        {/* Dimmed while Alfred answers: Enter waits until the answer is in, the follow-up kept. */}
        {fieldRow}
      </div>
    </div>
  );
}

const itemRoute = (item: ItemOut, edit = false): Route => ({page: 'calendar', date: null, item: item.id, at: item.occurrence_start, ...(edit ? {edit: true} as const : {})});
/** An item an answer rests on, where the calendar (the phone's Agenda) opens its detail. */
export const answerItemRoute = (item: AnswerItemOut): Route => ({page: 'calendar', date: null, item: item.id, at: item.occurrence_start});

/**
 * The floating detail's card for an item the answer rests on, beside the answer with its title level
 * with the row, as a Today line's sits beside the sidebar (under the row where there's no room). It shows the item as the calendar has it now, read from its
 * day. A task completes here, and Edit and Open in Calendar go there (one with no date has no day to open on, so Edit alone). One that's gone says so.
 */
function AnswerItemCard({turn, cited, from, timeZone, onClose}: {turn: number; cited: AnswerItemOut; from: 'src' | 'act'; timeZone: string; onClose: () => void}) {
  // A task with no date is read by its id, as it has no day.
  const {data: day, error} = useResource<ItemsOut>(cited.date ? itemsPath(cited.date, addDays(cited.date, 1)) : null);
  const {data: undated, error: undatedError} = useResource<ItemOut>(cited.date ? null : itemPath(cited.id));
  const {data: calendars} = useResource<CalendarOut[]>(CALENDARS_PATH);
  const item = cited.date ? day?.items.find(one => one.key === cited.key) ?? null : undated ?? null;
  const missing = Boolean(error ?? undatedError) || (cited.date ? day !== undefined && !item : false);
  useEffect(() => {
    if (!missing) return;
    showToast(`${cited.title} is no longer on your calendar`);
    onClose();
  }, [missing, cited.title, onClose]);
  if (!item) return null;
  return (
    <ItemCard item={item} calendar={calendars?.find(calendar => calendar.id === item.calendar_id)} timeZone={timeZone}
      line={`.answer ${from === 'src' ? '.src.item' : '.act-open'}[data-turn="${turn}"][data-key="${CSS.escape(cited.key)}"]`} lines=".answer .src.item, .answer .act-open"
      at={(line, host, size) => {
        // Beside the answer, its title level with the row: to its right, else (Alfred's window, at
        // the right end) to its left; where there's no room either side, under the row.
        const answer = rectIn(host.querySelector('.card.answer')!, host);
        const beside = answer.left + answer.width + 8;
        if (beside + size.width <= host.offsetWidth - 12) return {left: beside, top: line.top - 12};
        if (answer.left - 8 - size.width >= 12) return {left: answer.left - 8 - size.width, top: line.top - 12};
        return {left: line.left + line.width - size.width, top: line.top + line.height + 6};
      }}
      actions={{
        complete: task => void completeItem(task.id, !task.done, task.recurring && !task.done ? task.due_date : null)
          .then(() => showToast(`${task.done ? 'Reopened' : 'Completed'} ${task.title}`))
          .catch(toastFailure(task.done ? 'Failed to reopen' : 'Failed to complete')),
        // A task with no date has no place in Calendar to open in.
        ...(cited.date ? {open: (one: ItemOut) => navigate(itemRoute(one))} : {}),
      }}
      onClose={onClose} onEdit={() => navigate(itemRoute(item, true))} />
  );
}

/**
 * A job application the answer rests on: its company and status, then its role. It opens the
 * application on Jobs; on the phone, which has no Jobs, it shows but doesn't open.
 */
function ApplicationRow({application, opens}: {application: AnswerApplicationOut; opens: boolean}) {
  const mark = useFindMark();
  const content = (
    <>
      <span className="line">
        <span className="who ell" data-find={mark}>{application.company}</span>
        <span className="st">· {application.status}</span>
      </span>
      <span className="role" data-find={mark}>{application.title}</span>
    </>
  );
  if (!opens) return <div className="src app" data-application={application.application_id}>{content}</div>;
  return (
    <button type="button" className="src app" data-application={application.application_id}
      onClick={() => navigate({page: 'jobs', open: application.application_id})}>{content}</button>
  );
}

/**
 * The latest answer's choices when he asks which one the user means: each a button that sends its
 * words as their next message. They go as he starts answering it, or once any reply is sent.
 */
function Choices({choices, onPress}: {choices: string[]; onPress: (choice: string) => void}) {
  const mark = useFindMark();
  if (!choices.length) return null;
  return (
    <div className="choices" role="group" aria-label="Choices">
      {choices.map(choice => <button key={choice} type="button" className="btn out sm" data-find={mark} onClick={() => onPress(choice)}>{choice}</button>)}
    </div>
  );
}

/** Alfred's trail: each step done, its tool's glyph and what it did, then what it's doing now. It folds away once answered. */
function Trail({steps, folding = false, children}: {steps: AskStep[]; folding?: boolean; children?: ReactNode}) {
  if (!steps.length && !children) return null;
  return (
    <div className={folding ? 'trail folding' : 'trail'}>
      <div className="trail-in">
        {steps.map((step, index) => {
          const done = alfredStepDone(step);
          return <div className="done-step" key={`${index}:${done.text}`}><Icon name={done.icon} size={14} />{done.text}</div>;
        })}
        {children}
      </div>
    </div>
  );
}

function Bold({text}: {text: Parameters<typeof answerSegments>[0]}) {
  return <>{answerSegments(text).map((part, index) => (part.mark ? <b key={index}>{part.text}</b> : <Fragment key={index}>{part.text}</Fragment>))}</>;
}

/** A line with "Settings › AI" in it, that part a link to Settings › AI. The phone sets the key only on the desktop, so there it says so, with no link. */
export function SettingsLink({text}: {text: string}) {
  const phone = usePhone();
  const [before, ...after] = text.split('Settings › AI');
  if (!after.length) return <>{text}</>;
  if (phone) return <>{text.replace('Settings › AI', 'Settings › AI on the desktop')}</>;
  return <>{before}<button type="button" className="lnk" onClick={() => openSettings('ai')}>Settings › AI</button>{after.join('Settings › AI')}</>;
}

/** Under a long list of sources: "Show all 26", then "Show fewer". */
/**
 * A turn's sources behind Show all, as find reads them: their matches counted where they'd show, and
 * shown when find steps onto one, folded back when find ends (search/find.ts › registerFold).
 */
function FoldedSources({turnId, folded, open, setShown}: {turnId: number; folded: AnswerSourceOut[]; open: boolean; setShown: Dispatch<SetStateAction<ReadonlySet<number>>>}) {
  const find = useFind();
  const key = `sources:${turnId}`;
  useEffect(() => {
    const show = (on: boolean) => setShown(current => {
      const next = new Set(current);
      if (on) next.add(turnId);
      else next.delete(turnId);
      return next;
    });
    return registerFold(key, {unfold: () => show(true), fold: () => show(false)});
  }, [key, turnId, setShown]);
  const count = find.open ? folded.reduce((sum, source) => sum + countFinds(source.organisation ?? source.from_name, find.text) + countFinds(source.subject, find.text), 0) : 0;
  if (!folded.length || open) return null;
  return <span hidden data-find-hidden={key} data-find-count={count} />;
}

function MoreSources({more, onToggle}: {more: string | null; onToggle: () => void}) {
  if (!more) return null;
  return (
    <button type="button" className="more" onClick={onToggle}>
      <Icon name={more === 'Show fewer' ? 'keyboard_arrow_up' : 'keyboard_arrow_down'} size={16} />{more}
    </button>
  );
}
