// What a model call cost, for the AI usage ledger (Settings › AI). Standard text API rates in US
// dollars per million tokens: input, cached input reads, output. Anthropic's rates are the claude-api
// skill's pricing table, cached 2026-10-06, and for the 5.6 models Anthropic's pricing page, 2026-12.
// Cache reads cost 0.1× input except where they state otherwise: Opus 5.6, Opus 5.5 and Sonnet 5.5
// $0.20, Sonnet 5.6 $0.10, Fable 5.1 $0.25. Cache writes cost 1.25× input, for Anthropic's five
// minutes.
// Claude Haiku 5.5 bills a prompt over 100K tokens at 5× in every bucket. Dated snapshots price as
// their model. A model not listed has no cost (null, and the ledger keeps its tokens and records 0)
// rather than a guessed one.

interface Rate {
  input: number;
  cached: number;
  output: number;
}

const RATES: Record<string, Rate> = {
  'claude-haiku-4-5': {input: 1, cached: 0.1, output: 5},
  'claude-haiku-5-5': {input: 0.1, cached: 0.01, output: 0.5},
  'claude-sonnet-4-5': {input: 3, cached: 0.3, output: 15},
  'claude-sonnet-4-6': {input: 3, cached: 0.3, output: 15},
  'claude-sonnet-5': {input: 2, cached: 0.2, output: 10},
  'claude-sonnet-5-5': {input: 2, cached: 0.2, output: 10},
  'claude-sonnet-5-6': {input: 2, cached: 0.1, output: 10},
  'claude-opus-5-5': {input: 4, cached: 0.2, output: 20},
  'claude-opus-5-6': {input: 4, cached: 0.2, output: 20},
  'claude-fable-5': {input: 10, cached: 1, output: 50},
  'claude-fable-5-1': {input: 10, cached: 0.25, output: 50},
  'claude-opus-4-5': {input: 5, cached: 0.5, output: 25},
  'claude-opus-4-6': {input: 5, cached: 0.5, output: 25},
  'claude-opus-4-7': {input: 5, cached: 0.5, output: 25},
  'claude-opus-4-8': {input: 5, cached: 0.5, output: 25},
  'claude-opus-5': {input: 5, cached: 0.5, output: 25},
};

/** "claude-haiku-4-5-20251001" → "claude-haiku-4-5". */
const baseModel = (model: string) => model.replace(/-\d{8}$/, '');

export interface Tokens {
  // Every input token, cached reads and cache writes included.
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  // Claude's web searches, $10 per 1,000 on top of the tokens (the claude-api skill, 2026-10).
  webSearches?: number;
}

/** One web search, in millionths of a dollar. */
export const WEB_SEARCH_MICROS = 10_000;

/** The call's cost in millionths of a dollar, or null for a model without a known rate. */
export function costMicros(model: string, tokens: Tokens): number | null {
  const rate = RATES[baseModel(model)];
  if (!rate) return null;
  const cached = Math.min(tokens.cachedTokens, tokens.inputTokens);
  const writes = Math.min(tokens.cacheWriteTokens, tokens.inputTokens - cached);
  const plain = tokens.inputTokens - cached - writes;
  const premium = baseModel(model) === 'claude-haiku-5-5' && tokens.inputTokens > 100_000 ? 5 : 1;
  // Rates are dollars per million tokens, which is micro-dollars per token.
  const searches = (tokens.webSearches ?? 0) * WEB_SEARCH_MICROS;
  return Math.round((plain * rate.input + cached * rate.cached + writes * rate.input * 1.25 + tokens.outputTokens * rate.output) * premium) + searches;
}
