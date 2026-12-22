// Triage: its health, the pattern prompt, rules written and learned, and Settings › AI.
//
//   GET    /api/mail/triage                 TriageStatusOut (the Unsorted line: "Triage is down, as of 9:09 AM",
//                                           and the history extraction pass's progress)
//   GET    /api/mail/prompts                PatternPromptOut[] (newest first, and the Inbox shows the first)
//   POST   /api/mail/prompts/:id            {answer: 'yes' | 'no'}     PatternPromptOut[] (the prompts left)
//   GET    /api/mail/rules                  RuleOut[] (written by position, then learned, newest first)
//   POST   /api/mail/rules                  RuleInput                  RuleOut (201; a written rule, last)
//   PATCH  /api/mail/rules/:id              RuleUpdateInput            RuleOut
//   DELETE /api/mail/rules/:id[?waiting=cancel]  204 (a learned rule's prompt then stays quiet)
//   PUT    /api/mail/rules/order            {rule_ids}                 RuleOut[] (written rules' order)
//   GET    /api/mail/after-rules            AfterRuleOut[] (Noise, then FYI any kind, then each FYI kind)
//   POST   /api/mail/after-rules            AfterRuleInput             AfterRuleOut (201; 409 when its lane and kind has one)
//   PATCH  /api/mail/after-rules/:id        AfterRuleUpdateInput       AfterRuleOut
//   DELETE /api/mail/after-rules/:id        204
//   GET    /api/ai                          AiOut (Settings › AI: keys set, models in use, the catalogue, 30 days of
//                                           cost, News's group and this month's usage)
//
// AI keys stay write-only secrets (PUT /api/secrets/anthropic_api_key, …/openai_api_key). Model
// choices are settings (`ai.triage_model` and `ai.triage_strong_model`, where null uses the built-in
// one).
import {z} from 'zod';
import {KINDS, LANES, MESSAGE_TYPES} from '../enums.ts';
import type {AiProvider, Kind, Lane, MessageType} from '../enums.ts';
import {id} from './common.ts';

/**
 * Why an email is protected: it always goes to Attention and no rule or prompt moves it. Password,
 * recovery or two-step changes, an account deleted or locked, "critical" alerts, a "was this you?"
 * from a device or place the user doesn't use, and money leaving an account.
 */
export const PROTECTED_REASONS = [
  'password_changed', 'recovery_changed', 'two_step_changed', 'account_deleted', 'account_locked',
  'critical_alert', 'unfamiliar_sign_in', 'money_leaving',
] as const;
export type ProtectedReason = (typeof PROTECTED_REASONS)[number];

/**
 * What decided an email's lane: a rule (written or shipped), a learned rule, the cheap or strong
 * model, the unsure default (FYI), or the rules-only pass over backfilled history.
 */
export const TRIAGE_SOURCES = ['rule', 'learned_rule', 'cheap_model', 'strong_model', 'unsure', 'history'] as const;
export type TriageSource = (typeof TRIAGE_SOURCES)[number];

/** Triage is healthy while its last model call succeeded. Otherwise it's down (mail waits in Unsorted). */
export const TRIAGE_STATES = ['healthy', 'down'] as const;
export type TriageState = (typeof TRIAGE_STATES)[number];

/** "Triage is down, as of 9:09 AM": `as_of` is the last successful model call. */
export interface TriageStatusOut {
  state: TriageState;
  as_of: string | null;
  // The provider's words, or what's missing ("Add an Anthropic or OpenAI key in Settings › AI.").
  reason: string | null;
  // Emails waiting in Unsorted.
  unsorted: number;
  // The one-time model pass over backfilled history.
  history: HistoryExtractionOut;
}

/**
 * The extraction pass over backfilled history: backfilled emails the cheap model has read (`done`)
 * of all backfilled emails. It starts when every backfill has finished and a key is set (or from the
 * CLI). It waits while there's no key.
 */
export interface HistoryExtractionOut {
  state: 'not_started' | 'waiting_for_key' | 'running' | 'done';
  done: number;
  total: number;
}

/**
 * "You've cleared 4 Northwind newsletters without opening them. Send these to FYI from now on?"
 * The same organisation and type marked Done from the row, unopened, `count` times running
 * (`message_ids`, newest first, and imported corrections count but have no id). Never offered for
 * protected mail, so `protected` is always false. Yes makes a learned rule sending them to `lane`
 * as `kind`. No keeps this prompt quiet for good. `id` stays the same for an organisation and
 * type, while the count grows.
 */
export interface PatternPromptOut {
  id: number;
  organisation: string;
  type: MessageType;
  count: number;
  protected: false;
  message_ids: number[];
  lane: Extract<Lane, 'fyi'>;
  // The FYI group the learned rule would put them in (the kind they mostly had).
  kind: Kind;
}

export const patternPromptAnswerInput = z.strictObject({answer: z.enum(['yes', 'no'])});
export type PatternPromptAnswerInput = z.infer<typeof patternPromptAnswerInput>;

const phrase = z.string().trim().min(1).max(200);
const phrases = z.array(phrase).min(1).max(50);
const pattern = z.string().min(1).max(500).refine(value => {
  try {
    new RegExp(value, 'i');
    return true;
  } catch {
    return false;
  }
}, 'Not a valid regular expression');

/**
 * What a rule matches. Sender keys are alternatives (any one matching is enough). Every other key
 * present must match too. Text matches ignore case. `from_domains` matches the domain and its
 * subdomains ("woodgrovebank.example" matches "alerts.woodgrovebank.example"). `organisation` and
 * `type` match what triage extracted, so a rule with either applies once the model has read the
 * email.
 */
// The keys that only rule mail out: a match needs at least one key besides these.
const NARROWING_KEYS = new Set(['none_includes', 'from_name_excludes', 'subject_excludes', 'body_excludes']);

/** Whether a match has something to match, not only words that rule mail out. */
export const hasPositiveKey = (match: object) => Object.entries(match).some(([key, value]) => !NARROWING_KEYS.has(key) && value !== undefined);

export const ruleMatchSchema = z.strictObject({
  from_addresses: z.array(z.string().trim().toLowerCase().min(3).max(320)).min(1).max(50).optional(),
  from_domains: z.array(z.string().trim().toLowerCase().regex(/^([a-z0-9-]+\.)+[a-z]{2,63}$/, 'A domain such as woodgrovebank.example')).min(1).max(50).optional(),
  from_name_includes: phrases.optional(),
  // A field's "doesn't contain": none of these in that field. They only narrow a match, so
  // a match made of these alone has nothing to match.
  from_name_excludes: phrases.optional(),
  subject_includes: phrases.optional(),
  subject_excludes: phrases.optional(),
  subject_regex: pattern.optional(),
  body_includes: phrases.optional(),
  body_excludes: phrases.optional(),
  body_regex: pattern.optional(),
  // None of these anywhere (sender, subject, body): the escape hatch for risky words.
  none_includes: phrases.optional(),
  organisation: phrase.optional(),
  type: z.enum(MESSAGE_TYPES).optional(),
}).refine(match => hasPositiveKey(match), 'A rule needs something to match');
export type RuleMatch = z.infer<typeof ruleMatchSchema>;

/**
 * When a written rule trashes what it matches: never, as it arrives, or that long after
 * it arrived. Learned rules and the shipped defaults never trash.
 */
export const RULE_TRASH = ['never', 'now', '15m', '1h', '1d', '1w'] as const;
export type RuleTrash = (typeof RULE_TRASH)[number];

/**
 * Settings › Mail's "Add rule": a written rule ("From woodgrovebank.example → FYI · Money"). Noise has
 * no kind. Its actions (`mark_read`, `trash`) apply to mail arriving after it's saved, never to
 * protected mail.
 */
export const ruleInput = z.strictObject({
  match: ruleMatchSchema,
  lane: z.enum(LANES),
  kind: z.enum(KINDS).nullable().default(null),
  enabled: z.boolean().default(true),
  mark_read: z.boolean().default(false),
  trash: z.enum(RULE_TRASH).default('never'),
}).refine(rule => rule.lane !== 'noise' || rule.kind === null, 'Noise has no kind');
export type RuleInput = z.infer<typeof ruleInput>;

/**
 * What becomes of a rule's waiting trashes when it's turned off or deleted: cancel clears
 * their due times, so the emails stay, and run lets them go to the trash as planned. Left out, they run.
 */
export const RULE_WAITING = ['cancel', 'run'] as const;
export type RuleWaiting = (typeof RULE_WAITING)[number];

export const ruleUpdateInput = z.strictObject({
  match: ruleMatchSchema,
  lane: z.enum(LANES),
  kind: z.enum(KINDS).nullable(),
  enabled: z.boolean(),
  mark_read: z.boolean(),
  trash: z.enum(RULE_TRASH),
  // Only with `enabled: false`. An edit leaves the waiting trashes alone.
  waiting: z.enum(RULE_WAITING),
}).partial().refine(changes => Object.keys(changes).length > 0, 'Nothing to change')
  .refine(changes => changes.waiting === undefined || changes.enabled === false, 'Only turning a rule off decides its waiting trashes');
export type RuleUpdateInput = z.infer<typeof ruleUpdateInput>;

export const ruleOrderInput = z.strictObject({rule_ids: z.array(id).min(1)});

export const RULE_ORIGINS = ['written', 'learned'] as const;
export type RuleOrigin = (typeof RULE_ORIGINS)[number];

/** A rule in Settings › Mail: written ones in their order (drag), learned ones from pattern prompts. */
export interface RuleOut {
  id: number;
  origin: RuleOrigin;
  match: RuleMatch;
  lane: Lane;
  kind: Kind | null;
  // Written rules' order. Learned rules apply after every written one.
  position: number;
  enabled: boolean;
  // A written rule's actions. A learned rule's are always false and 'never'.
  mark_read: boolean;
  trash: RuleTrash;
  // Brought in by an import.
  imported: boolean;
  created_at: string;
  // Emails it sorted this calendar month ("9 this month").
  matches_this_month: number;
  // Emails it set to be trashed that haven't gone yet (not pinned): Turn off and Delete ask about them.
  trashes_waiting: number;
}

/**
 * The lanes an after-sorting rule watches: never Attention.
 */
export const AFTER_RULE_LANES = ['noise', 'fyi'] as const;
export type AfterRuleLane = (typeof AFTER_RULE_LANES)[number];

const doesSomething = (rule: {mark_read?: boolean; trash?: RuleTrash}) => rule.mark_read === true || (rule.trash !== undefined && rule.trash !== 'never');

/**
 * Settings › Mail's After sorting: "When an email lands in Noise → mark read". It acts after
 * whatever sorted the email and never changes its lane. FYI may be narrowed to one kind (null is
 * any kind), Noise has none. Its actions are a written rule's, on mail arriving after it's saved,
 * never protected mail. One rule per lane and kind.
 */
export const afterRuleInput = z.strictObject({
  lane: z.enum(AFTER_RULE_LANES),
  kind: z.enum(KINDS).nullable().default(null),
  enabled: z.boolean().default(true),
  mark_read: z.boolean().default(false),
  trash: z.enum(RULE_TRASH).default('never'),
}).refine(rule => rule.lane !== 'noise' || rule.kind === null, 'Noise has no kind')
  .refine(doesSomething, 'A rule needs something to do');
export type AfterRuleInput = z.infer<typeof afterRuleInput>;

export const afterRuleUpdateInput = z.strictObject({
  lane: z.enum(AFTER_RULE_LANES),
  kind: z.enum(KINDS).nullable(),
  enabled: z.boolean(),
  mark_read: z.boolean(),
  trash: z.enum(RULE_TRASH),
}).partial().refine(changes => Object.keys(changes).length > 0, 'Nothing to change');
export type AfterRuleUpdateInput = z.infer<typeof afterRuleUpdateInput>;

export interface AfterRuleOut {
  id: number;
  lane: AfterRuleLane;
  kind: Kind | null;
  enabled: boolean;
  mark_read: boolean;
  trash: RuleTrash;
  created_at: string;
  // Emails it acted on this calendar month ("9 this month").
  matches_this_month: number;
}

/** A model Settings › AI offers. */
export interface AiModelOut {
  id: string;
  provider: AiProvider;
  label: string;
}

export interface AiModelChoiceOut {
  provider: AiProvider;
  model: string;
}

/** Settings › AI: which keys are set (never their values), the models triage and Alfred use, and what they cost. */
export interface AiOut {
  keys: Record<AiProvider, boolean>;
  // Null when no key fits: triage can't use a model (Unsorted, unless a rule decides).
  triage: {cheap: AiModelChoiceOut | null; strong: AiModelChoiceOut | null; history: AiModelChoiceOut | null};
  // The model Alfred asks (`ai.alfred_model`, or the default for the key that's set). Null without a key.
  alfred: AiModelChoiceOut | null;
  // The model each setting's Default stands for with the keys that are set, whatever is chosen, so
  // the picker can say "Default (Claude Sonnet 5.5)". Null without a key.
  defaults: {triage_model: string | null; triage_strong_model: string | null; history_model: string | null; alfred_model: string | null};
  models: AiModelOut[];
  usage_30_days: {calls: number; input_tokens: number; output_tokens: number; cost_usd: number};
  // Settings › AI's News group (board 30b).
  news: NewsAiOut;
  // "Usage this month" (since local midnight on the 1st): Triage, search terms, reading
  // searches, Alfred, help me write and News, News in its parts.
  usage_this_month: {
    since: string;
    // Triage, with the summaries it writes of conversations.
    triage: AiUsageOut;
    search_terms: AiUsageOut;
    search_reading: AiUsageOut;
    alfred: AiUsageOut;
    // Help me write's drafts in the composer.
    mail_drafts: AiUsageOut;
    news: AiUsageOut & {articles: AiUsageOut; grouping: AiUsageOut; stories: AiUsageOut; ranking: AiUsageOut};
  };
}

export interface AiUsageOut {
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
}

/**
 * News's models and cost: Claude Haiku 5.5 reads each article and groups ("Articles and
 * grouping"), Claude Sonnet 5.5 writes stories and ranks them ("Stories and ranking"), on the
 * Anthropic key. Past the monthly cap (the `news.monthly_cap_usd` setting, $40 by default) story
 * summaries use Haiku for the rest of the month: `capped`, and `summaries_model` names what writes
 * them now.
 * The meter reads "$18.40 of $40" from `this_month_usd` and `monthly_cap_usd`.
 */
export interface NewsAiOut {
  articles_model: string;
  stories_model: string;
  summaries_model: string;
  capped: boolean;
  monthly_cap_usd: number;
  this_month_usd: number;
  // Why News can't sort ("News needs an Anthropic key in Settings › AI."). Null when it can.
  missing: string | null;
}

/**
 * The models Settings › AI lists: current Claude models (claude-api skill, 2026-12) and curated
 * OpenAI Responses models. Any other id can still be saved.
 */
export const AI_MODELS: readonly AiModelOut[] = [
  {id: 'claude-haiku-5-5', provider: 'anthropic', label: 'Claude Haiku 5.5'},
  {id: 'claude-sonnet-5-6', provider: 'anthropic', label: 'Claude Sonnet 5.6'},
  {id: 'claude-opus-5-6', provider: 'anthropic', label: 'Claude Opus 5.6'},
  {id: 'claude-sonnet-5-5', provider: 'anthropic', label: 'Claude Sonnet 5.5'},
  {id: 'claude-opus-5-5', provider: 'anthropic', label: 'Claude Opus 5.5'},
  {id: 'claude-haiku-4-5', provider: 'anthropic', label: 'Claude Haiku 4.5'},
  {id: 'claude-sonnet-4-6', provider: 'anthropic', label: 'Claude Sonnet 4.6'},
  {id: 'gpt-5.4-nano', provider: 'openai', label: 'GPT-5.4 nano'},
  {id: 'gpt-5.4-mini', provider: 'openai', label: 'GPT-5.4 mini'},
  {id: 'gpt-5.5', provider: 'openai', label: 'GPT-5.5'},
  {id: 'gpt-5.6-luna', provider: 'openai', label: 'GPT-5.6 Luna'},
  {id: 'gpt-5.6-sol', provider: 'openai', label: 'GPT-5.6 Sol'},
];
