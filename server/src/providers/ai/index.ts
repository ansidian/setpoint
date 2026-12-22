// The model provider over plain HTTPS (bring your own key, set in Settings › AI): Anthropic's
// Messages API, asked to answer through one forced tool. Triage uses it. Alfred uses its
// conversation form at the end. The base URL is configurable so tests point it at a fake on
// 127.0.0.1. No test reaches a real provider. A dev run does, with the dev key in Settings › AI,
// unless SETPOINT_DEV_AI_URL points it at a fake.
//
// The forced tool, thinking off on Anthropic
// (Sonnet 5 and Opus 5 think by default, which conflicts with a forced tool), the cacheable system
// and tool prefix, a long wedge-breaker timeout, and usage read from every answer. Refusals become
// ProviderErrors for the one retry policy. A refused key (401, 403) needs a new key. 429 waits
// (Retry-After). 529 (Anthropic overloaded), 5xx and timeouts are transient. The rest are permanent.
// An answer without a usable tool call isn't an error: `toolInput` is null and triage treats it as
// unsure.
//
// The newest Claude models changed what a request may say (the claude-api skill's model notes,
// 2026-10). Claude Sonnet 5.5, Opus 5.5, Fable 5.1 and Mythos 5.1 refuse a forced `tool_choice` (400),
// so they get `auto` and the system prompt's instruction to answer with the tool. Sonnet 5.5 refuses
// `thinking: disabled` and turns thinking off with `between_tools` instead. Opus 5.5 and the Fable
// and Mythos models can't turn thinking off at all, so it's left out. Haiku 5.5 and older models keep
// the forced tool with thinking off.
//
// Sonnet 5.6 and Opus 5.6 (the skill's notes, 2026-12) refuse a forced tool and can't turn thinking
// off either. One-shot calls ask them at low effort, with room for thinking above the caller's output
// limit. A conversation on them asks the API to drop the thinking it would refuse: see `conversationHeaders`.
//
// A call may also allow Claude's web search (Jobs's JD lookup). The server tool goes beside the
// answer's tool, and the model chooses when to answer (`auto`). A turn the API pauses (`pause_turn`)
// is sent back to go on. The searches are counted for the ledger, which prices them.
import type {AiProvider} from '@setpoint/shared';
import {kindOfStatus, ProviderError} from '../../sync/errors.ts';

export interface AiEndpoints {
  anthropic: string;
}

export const AI_ENDPOINTS: AiEndpoints = {anthropic: 'https://api.anthropic.com'};

export interface ToolSpec {
  name: string;
  description: string;
  // JSON Schema for the tool's input.
  schema: Record<string, unknown>;
  // In a streamed conversation, the input comes as the model writes it (`eager_input_streaming`),
  // not a whole key and value at a time. Alfred's `answer`, so its words show as they're written.
  streamsInput?: boolean;
}

export interface ModelRequest {
  model: string;
  system: string;
  tool: ToolSpec;
  input: string;
  maxOutputTokens: number;
  // Anthropic only: Claude's web search (a server tool) beside the answer's tool, searching at most
  // this many times. The model then chooses when to answer (`auto`), and a turn the API pauses is
  // resumed until it does.
  webSearch?: {maxUses: number};
  signal?: AbortSignal;
}

/** Tokens as billed: `inputTokens` counts every input token, cached reads and cache writes included. */
export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  // Web searches run (billed per search, src/domain/aiCost.ts). Only on a call that allowed them.
  webSearches?: number;
}

export interface ModelAnswer {
  provider: AiProvider;
  // The model that answered (a dated snapshot, as the provider names it).
  model: string;
  // The forced tool's input, or null when the answer had no usable tool call.
  toolInput: Record<string, unknown> | null;
  usage: ModelUsage;
}

export interface ModelClient {
  call(request: ModelRequest): Promise<ModelAnswer>;
}

export interface ClientOptions {
  apiKey: string;
  baseUrl?: string;
  // 120 s: models legitimately run long. This breaks a wedged connection. It isn't a budget.
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0);

function retryAfterMs(response: Response): number | null {
  const header = response.headers.get('retry-after');
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

/** A refusal in the provider's own words: "Anthropic: Overloaded (529)". */
async function refusal(response: Response): Promise<ProviderError> {
  let message = '';
  try {
    const body = JSON.parse(await response.text()) as {error?: {message?: string} | string};
    message = typeof body.error === 'string' ? body.error : body.error?.message ?? '';
  } catch {
    // Not JSON: the status says it.
  }
  const status = response.status;
  const said = `Anthropic: ${message || response.statusText || 'request refused'} (${status})`;
  if (status === 401 || status === 403) return new ProviderError('auth', `${said}. Check the Anthropic key in Settings › AI.`, {status});
  // Anthropic's "overloaded" status: transient, like a 5xx.
  if (status === 529) return new ProviderError('transient', said, {status, retryAfterMs: retryAfterMs(response)});
  return new ProviderError(kindOfStatus(status), said, {status, retryAfterMs: retryAfterMs(response)});
}

async function post(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    return await fetch(url, {
      method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new ProviderError('transient', 'Anthropic didn\'t answer in time.');
    }
    throw new ProviderError('transient', `Anthropic couldn't be reached: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function json(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    if (isRecord(body)) return body;
  } catch {
    // Below.
  }
  throw new ProviderError('transient', `Anthropic answered with something that isn't its API's JSON (${response.status}).`);
}

const NO_FORCED_TOOL = /^claude-(sonnet-5-[56]|opus-5-[56]|fable-5-1|mythos-5-1)\b/;
const THINKING_ALWAYS_ON = /^claude-(sonnet-5-6|opus-5-[56]|fable-|mythos-)/;
const CLAUDE_5_6 = /^claude-(sonnet|opus)-5-6\b/;
// Thinking counts toward `max_tokens`: the room a one-shot call leaves for it on Sonnet and Opus 5.6.
const THINKING_ROOM_TOKENS = 4000;

/** How a model is asked to answer through the tool, and with thinking off where it can be. */
export function anthropicToolShape(model: string, tool: string): {tool_choice: Record<string, string>; thinking?: Record<string, string>} {
  const tool_choice: Record<string, string> = NO_FORCED_TOOL.test(model) ? {type: 'auto'} : {type: 'tool', name: tool};
  if (THINKING_ALWAYS_ON.test(model)) return {tool_choice};
  return {tool_choice, thinking: /^claude-sonnet-5-5\b/.test(model) ? {type: 'between_tools'} : {type: 'disabled'}};
}

/** Claude's web search, as the claude-api skill has it (2026-10): the version with dynamic filtering. */
export const WEB_SEARCH_TOOL = 'web_search_20260209';
// A paused turn (stop_reason `pause_turn`, the server's own loop running long) is sent back to go on,
// at most this many times.
const MAX_RESUMES = 4;

/** Anthropic's Messages API with the tool (forced where the model allows), thinking off where it can be, and the system and tool marked cacheable. */
export function anthropicClient({apiKey, baseUrl = AI_ENDPOINTS.anthropic, timeoutMs = DEFAULT_TIMEOUT_MS}: ClientOptions): ModelClient {
  return {
    async call(request) {
      const cache = {type: 'ephemeral'};
      const shape = anthropicToolShape(request.model, request.tool.name);
      const search = request.webSearch;
      const tool = {name: request.tool.name, description: request.tool.description, input_schema: request.tool.schema, cache_control: cache};
      const messages: unknown[] = [{role: 'user', content: request.input}];
      const total = {inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, webSearches: 0};
      for (let turn = 0; ; turn += 1) {
        const response = await post(`${baseUrl}/v1/messages`, {'x-api-key': apiKey, 'anthropic-version': '2023-06-01'}, {
          model: request.model,
          ...(CLAUDE_5_6.test(request.model)
            ? {max_tokens: request.maxOutputTokens + THINKING_ROOM_TOKENS, output_config: {effort: 'low'}}
            : {max_tokens: request.maxOutputTokens}),
          system: [{type: 'text', text: request.system, cache_control: cache}],
          // With web search the model searches first, so it can't be made to answer at once.
          ...(search
            ? {tools: [{type: WEB_SEARCH_TOOL, name: 'web_search', max_uses: search.maxUses}, tool], tool_choice: {type: 'auto'}, ...(shape.thinking ? {thinking: shape.thinking} : {})}
            : {tools: [tool], ...shape}),
          messages,
        }, timeoutMs, request.signal);
        if (!response.ok) throw await refusal(response);
        const body = await json(response);
        const usage = isRecord(body.usage) ? body.usage : {};
        const cachedTokens = count(usage.cache_read_input_tokens);
        const cacheWriteTokens = count(usage.cache_creation_input_tokens);
        // Anthropic's input_tokens leaves out cache reads and writes. Count them all as input.
        total.inputTokens += count(usage.input_tokens) + cachedTokens + cacheWriteTokens;
        total.outputTokens += count(usage.output_tokens);
        total.cachedTokens += cachedTokens;
        total.cacheWriteTokens += cacheWriteTokens;
        total.webSearches += count(isRecord(usage.server_tool_use) ? usage.server_tool_use.web_search_requests : 0);
        const content = Array.isArray(body.content) ? body.content : [];
        if (search && body.stop_reason === 'pause_turn' && turn < MAX_RESUMES) {
          messages.push({role: 'assistant', content});
          continue;
        }
        const block = content.find(item => isRecord(item) && item.type === 'tool_use' && item.name === request.tool.name);
        const {webSearches, ...tokens} = total;
        return {
          provider: 'anthropic',
          model: typeof body.model === 'string' ? body.model : request.model,
          toolInput: isRecord(block) && isRecord(block.input) ? block.input : null,
          usage: search ? {...tokens, webSearches} : tokens,
        };
      }
    },
  };
}

// ---- Conversations with tools (Alfred) ----
//
// Alfred talks with a model over several turns. The model asks for tools, and Setpoint runs them and
// sends back their results, until it answers. It uses the same key, endpoint, refusals and usage as
// the one-shot call above. The tool choice is the model's own (`auto`, which every model accepts),
// and thinking is off where the model allows it, as above.
//
// The transcript is the provider's own message list, kept by the caller and only ever appended to
// (a user turn it ends in takes the next words, so turns alternate). Each turn's output goes back
// exactly as it came (thinking blocks included), which the newest models require.
//
// A turn can stream (Alfred's do): the blocks are rebuilt from the events, and a tool marked
// `streamsInput` sends its input as it's written (`eager_input_streaming`). The caller's signal
// stops it part way, and what had come back is the turn: no half thinking, and the call still being
// written closed as it stood (its raw text under INVALID_JSON when it isn't JSON yet).

export interface ToolCall {
  id: string;
  name: string;
  // Null when the arguments weren't a JSON object.
  input: Record<string, unknown> | null;
}

export interface ToolResult {
  id: string;
  output: string;
  error?: boolean;
  // A PDF sent with the result, as a document block after its text.
  document?: {data: string; title: string};
}

export interface ConverseRequest {
  model: string;
  system: string;
  tools: ToolSpec[];
  transcript: unknown[];
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export interface ConverseTurn {
  provider: AiProvider;
  model: string;
  // Why the turn ended: it wants tools run, it's done, it ran out of room, or it declined.
  stop: 'tool_use' | 'end' | 'max_tokens' | 'refusal';
  text: string;
  toolCalls: ToolCall[];
  usage: ModelUsage;
  // The turn as the provider sent it, to append to the transcript.
  assistant: unknown[];
}

/** A tool call the model is still writing in a streamed turn: its input's JSON so far. */
export interface OpenToolCall {
  id: string;
  name: string;
  partialJson: string;
}

/** A streamed turn: the turn as `converse` gives it, or stopped by the caller's signal part way. */
export type StreamedTurn = ConverseTurn | StoppedTurn;

/**
 * A turn the caller's signal stopped. `assistant` holds the blocks the model had finished (text
 * written so far, tool calls whose input had closed, thinking with its signature), or nothing.
 * `open` is the tool call it was still writing, in `assistant` as far as it got but not in
 * `toolCalls`, which hold only the calls whose input closed. Usage is what the stream had said: the input from
 * its start, the output estimated from what had come, as the provider bills a stopped answer's
 * tokens and says how many only at its end.
 */
export interface StoppedTurn {
  provider: AiProvider;
  model: string;
  stop: 'stopped';
  text: string;
  toolCalls: ToolCall[];
  open: OpenToolCall | null;
  usage: ModelUsage;
  assistant: unknown[];
}

export interface ConversationClient {
  converse(request: ConverseRequest): Promise<ConverseTurn>;
  // The same turn streamed: `onInput` hears each tool call's input as it's written (its JSON so
  // far). With `request.signal` aborted part way, the turn comes back stopped rather than failing.
  converseStream(request: ConverseRequest, onInput?: (call: OpenToolCall) => void): Promise<StreamedTurn>;
  // A user turn: the last turn's tool results (if any), then what the user said.
  userTurn(text: string, results?: ToolResult[]): unknown[];
  // Tool results on their own, to continue after tool calls.
  toolResults(results: ToolResult[]): unknown[];
  // The transcript with what the user says next: a user turn after it, or, where it already ends in
  // one (a question stopped before the model wrote anything), added to that turn, so turns still
  // alternate.
  continueWith(transcript: unknown[], text: string, results?: ToolResult[]): unknown[];
}

const anthropicResults = (results: ToolResult[]) => results.map(result => ({
  type: 'tool_result', tool_use_id: result.id,
  content: result.document
    ? [{type: 'text', text: result.output}, {type: 'document', source: {type: 'base64', media_type: 'application/pdf', data: result.document.data}, title: result.document.title}]
    : result.output,
  ...(result.error ? {is_error: true} : {}),
}));

/**
 * Sonnet and Opus 5.6 refuse (400) a conversation whose system prompt or tools changed since their
 * thinking was written. Alfred's change with the date, the saved places and Settings › Alfred, so on
 * these models a conversation has that thinking dropped instead, a setting that takes this beta header.
 */
const conversationHeaders = (model: string): Record<string, string> => (CLAUDE_5_6.test(model) ? {'anthropic-beta': 'thinking-binding-controls-2026-08-01'} : {});
const DROP_CHANGED_THINKING = {type: 'adaptive', block_binding: {prefix_mismatch_behavior: 'drop_block'}};

/** A conversation's request body: the tools (the last one marking the cacheable prefix), thinking off where the model allows. */
function conversationBody(request: ConverseRequest, stream: boolean) {
  const thinking = CLAUDE_5_6.test(request.model) ? DROP_CHANGED_THINKING : anthropicToolShape(request.model, '').thinking;
  return {
    model: request.model,
    max_tokens: request.maxOutputTokens,
    system: [{type: 'text', text: request.system, cache_control: {type: 'ephemeral'}}],
    tools: request.tools.map((tool, index) => ({
      name: tool.name, description: tool.description, input_schema: tool.schema,
      ...(stream && tool.streamsInput ? {eager_input_streaming: true} : {}),
      ...(index === request.tools.length - 1 ? {cache_control: {type: 'ephemeral'}} : {}),
    })),
    tool_choice: {type: 'auto'},
    ...(thinking ? {thinking} : {}),
    // The conversation so far is cached too, so each turn reads the last one's prefix.
    cache_control: {type: 'ephemeral'},
    messages: request.transcript,
    ...(stream ? {stream: true} : {}),
  };
}

const stopOf = (stopReason: unknown, toolCalls: ToolCall[]): ConverseTurn['stop'] =>
  (stopReason === 'refusal' ? 'refusal' : stopReason === 'max_tokens' ? 'max_tokens' : toolCalls.length ? 'tool_use' : 'end');

const callsOf = (content: Record<string, unknown>[]): ToolCall[] => content.filter(block => block.type === 'tool_use').map(block => ({
  id: String(block.id), name: String(block.name), input: isRecord(block.input) ? block.input : null,
}));

const textOf = (content: Record<string, unknown>[]) => content.filter(block => block.type === 'text').map(block => String(block.text ?? '')).join('');

/** A tool call's input as it closed: its JSON, `{}` when the model wrote none, or the raw text kept under INVALID_JSON, as Anthropic's docs advise for input that isn't JSON. */
function closedInput(json: string): Record<string, unknown> {
  if (!json.trim()) return {};
  try {
    const value: unknown = JSON.parse(json);
    if (isRecord(value)) return value;
  } catch {
    // Below.
  }
  return {INVALID_JSON: json};
}

/** The server-sent events of a response body, one parsed `data` at a time. */
async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const decoder = new TextDecoder();
  let buffer = '';
  const reader = body.getReader();
  try {
    for (;;) {
      const {value, done} = await reader.read();
      buffer += decoder.decode(value, {stream: !done});
      let end: number;
      while ((end = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const raw = buffer.slice(0, end);
        buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, '');
        const data = raw.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
        if (!data) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          throw new ProviderError('transient', 'Anthropic streamed something that isn\'t its API\'s JSON.');
        }
        if (isRecord(parsed)) yield parsed;
      }
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

/** A streamed answer's `error` event as the refusal its status would be. */
function streamError(event: Record<string, unknown>): ProviderError {
  const error = isRecord(event.error) ? event.error : {};
  const message = typeof error.message === 'string' ? error.message : 'request refused';
  const status = error.type === 'overloaded_error' ? 529 : error.type === 'rate_limit_error' ? 429 : error.type === 'api_error' ? 500 : 400;
  return new ProviderError(status === 400 ? 'permanent' : 'transient', `Anthropic: ${message} (${status})`, {status});
}

// A stopped turn's output, estimated from what it had written: about four characters a token.
const CHARS_PER_TOKEN = 4;

export function anthropicConversation({apiKey, baseUrl = AI_ENDPOINTS.anthropic, timeoutMs = DEFAULT_TIMEOUT_MS}: ClientOptions): ConversationClient {
  const headers = {'x-api-key': apiKey, 'anthropic-version': '2023-06-01'};
  return {
    async converse(request) {
      const response = await post(`${baseUrl}/v1/messages`, {...headers, ...conversationHeaders(request.model)}, conversationBody(request, false), timeoutMs, request.signal);
      if (!response.ok) throw await refusal(response);
      const body = await json(response);
      const usage = isRecord(body.usage) ? body.usage : {};
      const cachedTokens = count(usage.cache_read_input_tokens);
      const cacheWriteTokens = count(usage.cache_creation_input_tokens);
      const content = Array.isArray(body.content) ? body.content.filter(isRecord) : [];
      const toolCalls = callsOf(content);
      return {
        provider: 'anthropic',
        model: typeof body.model === 'string' ? body.model : request.model,
        stop: stopOf(body.stop_reason, toolCalls),
        text: textOf(content),
        toolCalls,
        usage: {inputTokens: count(usage.input_tokens) + cachedTokens + cacheWriteTokens, outputTokens: count(usage.output_tokens), cachedTokens, cacheWriteTokens},
        assistant: [{role: 'assistant', content}],
      };
    },
    async converseStream(request, onInput) {
      // What the stream has said so far, kept so a stop part way can still say it.
      let model = request.model;
      const usage = {inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0};
      let stopReason: unknown = null;
      // Whether the stream said it was done: one that just ends broke off.
      let finished = false;
      // The blocks by their index: each one's content, its tool input's JSON so far, and whether it closed.
      const blocks: {block: Record<string, unknown>; json: string; closed: boolean}[] = [];
      let written = 0;
      const stopped = (): StoppedTurn => {
        const content: Record<string, unknown>[] = [];
        let open: OpenToolCall | null = null;
        for (const {block, json, closed} of blocks.filter(Boolean)) {
          if (block.type === 'tool_use') {
            // A call still being written goes as far as it got, its input closed as it stands.
            if (!closed && !open) open = {id: String(block.id), name: String(block.name), partialJson: json};
            content.push({...block, input: closed ? block.input : closedInput(json)});
          } else if (block.type === 'text') {
            if (String(block.text ?? '').trim()) content.push(block);
          } else if (closed && (block.type !== 'thinking' || block.signature)) {
            content.push(block);
          } else {
            // Thinking cut off before its signature can't go back: nothing after it can either.
            break;
          }
        }
        // A turn can't end on thinking.
        while (content.at(-1)?.type === 'thinking' || content.at(-1)?.type === 'redacted_thinking') content.pop();
        // The calls whose input closed; the open one goes on its own.
        const toolCalls = callsOf(content).filter(call => call.id !== open?.id);
        return {
          provider: 'anthropic', model, stop: 'stopped', text: textOf(content), toolCalls, open,
          usage: {...usage, outputTokens: Math.max(usage.outputTokens, Math.ceil(written / CHARS_PER_TOKEN))},
          assistant: content.length ? [{role: 'assistant', content}] : [],
        };
      };
      const aborted = () => request.signal?.aborted === true;
      let response: Response;
      try {
        response = await post(`${baseUrl}/v1/messages`, {...headers, ...conversationHeaders(request.model)}, conversationBody(request, true), timeoutMs, request.signal);
      } catch (error) {
        if (aborted()) return stopped();
        throw error;
      }
      if (!response.ok) throw await refusal(response);
      if (!response.body) throw new ProviderError('transient', 'Anthropic answered with no stream.');
      try {
        for await (const event of events(response.body)) {
          if (event.type === 'error') throw streamError(event);
          if (event.type === 'message_start' && isRecord(event.message)) {
            const start = isRecord(event.message.usage) ? event.message.usage : {};
            if (typeof event.message.model === 'string') model = event.message.model;
            usage.cachedTokens = count(start.cache_read_input_tokens);
            usage.cacheWriteTokens = count(start.cache_creation_input_tokens);
            // Anthropic's input_tokens leaves out cache reads and writes. Count them all as input.
            usage.inputTokens = count(start.input_tokens) + usage.cachedTokens + usage.cacheWriteTokens;
            usage.outputTokens = count(start.output_tokens);
          } else if (event.type === 'content_block_start' && isRecord(event.content_block) && typeof event.index === 'number') {
            blocks[event.index] = {block: {...event.content_block}, json: '', closed: false};
          } else if (event.type === 'content_block_delta' && isRecord(event.delta) && typeof event.index === 'number' && blocks[event.index]) {
            const at = blocks[event.index]!;
            const delta = event.delta;
            if (delta.type === 'text_delta' && typeof delta.text === 'string') {
              at.block.text = String(at.block.text ?? '') + delta.text;
              written += delta.text.length;
            } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
              at.json += delta.partial_json;
              written += delta.partial_json.length;
              onInput?.({id: String(at.block.id), name: String(at.block.name), partialJson: at.json});
            } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
              at.block.thinking = String(at.block.thinking ?? '') + delta.thinking;
              written += delta.thinking.length;
            } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
              at.block.signature = String(at.block.signature ?? '') + delta.signature;
            }
          } else if (event.type === 'content_block_stop' && typeof event.index === 'number' && blocks[event.index]) {
            const at = blocks[event.index]!;
            if (at.block.type === 'tool_use') at.block.input = closedInput(at.json);
            at.closed = true;
          } else if (event.type === 'message_stop') {
            finished = true;
          } else if (event.type === 'message_delta') {
            if (isRecord(event.delta) && event.delta.stop_reason) stopReason = event.delta.stop_reason;
            // Cumulative, so the last one says them all.
            const delta = isRecord(event.usage) ? event.usage : {};
            if (typeof delta.output_tokens === 'number') usage.outputTokens = count(delta.output_tokens);
            if (typeof delta.input_tokens === 'number') {
              usage.cachedTokens = count(delta.cache_read_input_tokens ?? usage.cachedTokens);
              usage.cacheWriteTokens = count(delta.cache_creation_input_tokens ?? usage.cacheWriteTokens);
              usage.inputTokens = count(delta.input_tokens) + usage.cachedTokens + usage.cacheWriteTokens;
            }
          }
        }
      } catch (error) {
        if (aborted()) return stopped();
        if (error instanceof ProviderError) throw error;
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new ProviderError('transient', 'Anthropic didn\'t answer in time.');
        throw new ProviderError('transient', `Anthropic's stream broke off: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (aborted()) return stopped();
      if (!finished) throw new ProviderError('transient', 'Anthropic\'s stream broke off before the answer was done.');
      const content = blocks.filter(Boolean).map(({block}) => block);
      const toolCalls = callsOf(content);
      return {provider: 'anthropic', model, stop: stopOf(stopReason, toolCalls), text: textOf(content), toolCalls, usage, assistant: [{role: 'assistant', content}]};
    },
    userTurn: (text, results = []) => [{role: 'user', content: results.length ? [...anthropicResults(results), {type: 'text', text}] : text}],
    toolResults: results => [{role: 'user', content: anthropicResults(results)}],
    continueWith(transcript, text, results = []) {
      const last = transcript.at(-1);
      if (!isRecord(last) || last.role !== 'user') return [...transcript, {role: 'user', content: results.length ? [...anthropicResults(results), {type: 'text', text}] : text}];
      const had = typeof last.content === 'string' ? [{type: 'text', text: last.content}] : Array.isArray(last.content) ? last.content : [];
      return [...transcript.slice(0, -1), {role: 'user', content: [...had, ...anthropicResults(results), {type: 'text', text}]}];
    },
  };
}
