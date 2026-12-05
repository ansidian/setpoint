// A fake Anthropic on 127.0.0.1, answering as its Messages API does (a tool_use block, usage with
// cache reads and writes; 401 authentication_error, 429 rate_limit_error with retry-after, 529
// overloaded_error). Tests answer each request themselves, or make it hang, leave out the tool call,
// or send broken arguments. For a conversation (Alfred) they answer with tool calls, text or a
// refusal, reading the transcript the request carries. A request that asks to stream (Alfred's) is
// answered as Anthropic streams: each block in several chunks of server-sent events. A streamed turn
// can stop part way (`holdAfter`), held until the test lets it go or Setpoint drops it, or break
// off without its end (`cut`). Alfred's intent check (its one tool `judge_request`) is answered
// apart, "asked" unless the test says otherwise (`intent`), and kept apart (`intents`), so a test's
// script for Alfred's turns never meets it. No test reaches a real model provider.
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import {onTestFinished} from 'vitest';

// `openai` stands for a key stored while OpenAI was a provider, which nothing reads now.
export const FAKE_KEYS = {anthropic: 'sk-ant-fake-key', openai: 'sk-fake-key'} as const;

export interface FakeRequest {
  model: string;
  // The system prompt, and the email as sent.
  system: string;
  input: string;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  headers: http.IncomingHttpHeaders;
}

type FakeUsage = {input?: number; output?: number; cacheRead?: number; cacheWrite?: number};

export type FakeAnswer =
  | {tool: Record<string, unknown>; usage?: FakeUsage; model?: string}
  // A conversation's turn (Alfred): tool calls by name, with optional text and an Anthropic thinking
  // block (sent back verbatim on the next turn), or text alone to end the turn.
  // Streamed, `holdAfter` sends that many chunks of the turn and then waits (`paused`, `release`);
  // `cut` ends the stream there instead, without its end.
  | {calls: {name: string; input: unknown}[]; text?: string; thinking?: boolean; usage?: FakeUsage; model?: string; holdAfter?: number; cut?: boolean}
  | {text: string; usage?: FakeUsage; model?: string}
  | 'refusal'
  | {status: number; body?: unknown; headers?: Record<string, string>}
  | 'overloaded' | 'rate_limited' | 'server_error' | 'hang' | 'no_tool' | 'broken_arguments' | 'not_json';

type Handler = (request: FakeRequest) => FakeAnswer;

const ERRORS = {
  auth: {type: 'error', error: {type: 'authentication_error', message: 'invalid x-api-key'}},
  rate: {type: 'error', error: {type: 'rate_limit_error', message: 'Number of request tokens has exceeded your per-minute rate limit'}},
  overloaded: {type: 'error', error: {type: 'overloaded_error', message: 'Overloaded'}},
  server: {type: 'error', error: {type: 'api_error', message: 'Internal server error'}},
};

export async function fakeModels() {
  const requests: FakeRequest[] = [];
  const hanging: http.ServerResponse[] = [];
  let handler: Handler = () => ({status: 500, body: {error: {message: 'No answer set in the test'}}});
  const intents: FakeRequest[] = [];
  let intentHandler: Handler = () => ({tool: {verdict: 'asked'}});
  let ids = 0;
  // A streamed turn held part way: let go by `release`; `paused` resolves once one is held.
  let held: (() => void) | null = null;
  let pausedNow: (() => void) | null = null;
  let pausing = new Promise<void>(resolve => (pausedNow = resolve));
  // Resolves when Setpoint drops a held stream before its end (Stop).
  let droppedNow: (() => void) | null = null;
  const dropping = new Promise<void>(resolve => (droppedNow = resolve));

  const send = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, {'content-type': 'application/json', ...headers});
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };

  /** A turn as Anthropic streams it: text and tool input in chunks of a few characters. */
  const stream = (res: http.ServerResponse, id: string, model: string, content: Record<string, unknown>[], stopReason: string, usage: Record<string, number>, {holdAfter, cut}: {holdAfter?: number; cut?: boolean}) => {
    const events: Record<string, unknown>[] = [{type: 'message_start', message: {id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: {...usage, output_tokens: 1}}}];
    const chunks = (text: string) => text.match(/[\s\S]{1,8}/g) ?? [];
    content.forEach((block, index) => {
      if (block.type === 'text') {
        events.push({type: 'content_block_start', index, content_block: {type: 'text', text: ''}});
        for (const chunk of chunks(String(block.text))) events.push({type: 'content_block_delta', index, delta: {type: 'text_delta', text: chunk}});
      } else if (block.type === 'thinking') {
        events.push({type: 'content_block_start', index, content_block: {type: 'thinking', thinking: '', signature: ''}});
        events.push({type: 'content_block_delta', index, delta: {type: 'signature_delta', signature: block.signature}});
      } else {
        events.push({type: 'content_block_start', index, content_block: {type: 'tool_use', id: block.id, name: block.name, input: {}}});
        for (const chunk of chunks(JSON.stringify(block.input))) events.push({type: 'content_block_delta', index, delta: {type: 'input_json_delta', partial_json: chunk}});
      }
      events.push({type: 'content_block_stop', index});
    });
    events.push({type: 'message_delta', delta: {stop_reason: stopReason, stop_sequence: null}, usage: {output_tokens: usage.output_tokens}}, {type: 'message_stop'});
    res.writeHead(200, {'content-type': 'text/event-stream'});
    const write = (event: Record<string, unknown>) => res.write(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
    const part = holdAfter ?? (cut ? 4 : events.length);
    events.slice(0, part).forEach(write);
    if (part >= events.length) return void res.end();
    if (cut) return void res.end();
    res.on('close', () => {
      if (!res.writableFinished) droppedNow?.();
    });
    held = () => {
      events.slice(part).forEach(write);
      res.end();
    };
    hanging.push(res);
    pausedNow?.();
  };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => (raw += chunk));
    req.on('end', () => {
      if (req.url !== '/v1/messages' || req.method !== 'POST') return send(res, 404, {error: {message: `No route ${req.method} ${req.url}`}});
      const body = JSON.parse(raw);
      if (req.headers['x-api-key'] !== FAKE_KEYS.anthropic) return send(res, 401, ERRORS.auth);
      const request: FakeRequest = {model: body.model, headers: req.headers, body, system: body.system?.[0]?.text ?? '', input: body.messages?.[0]?.content ?? ''};
      const intent = body.tools?.[0]?.name === 'judge_request';
      (intent ? intents : requests).push(request);
      const answer = (intent ? intentHandler : handler)(request);
      const toolName = body.tools?.[0]?.name;
      if (answer === 'hang') return void hanging.push(res);
      if (answer === 'not_json') return send(res, 200, '<html>Bad gateway</html>', {'content-type': 'text/html'});
      if (answer === 'rate_limited') return send(res, 429, ERRORS.rate, {'retry-after': '20'});
      if (answer === 'overloaded') return send(res, 529, ERRORS.overloaded);
      if (answer === 'server_error') return send(res, 500, ERRORS.server);
      if (typeof answer === 'object' && 'status' in answer) return send(res, answer.status, answer.body ?? {}, answer.headers);
      if (answer === 'refusal' || (typeof answer === 'object' && !('tool' in answer))) {
        ids += 1;
        const turn = answer === 'refusal' ? {calls: [], text: ''} : {calls: 'calls' in answer ? answer.calls : [], text: answer.text ?? '', thinking: 'thinking' in answer && answer.thinking};
        const usage = answer === 'refusal' ? {} : answer.usage ?? {};
        const model = (answer === 'refusal' ? undefined : answer.model) ?? body.model;
        const content = [
          ...(turn.thinking ? [{type: 'thinking', thinking: '', signature: `sig_${ids}`}] : []),
          ...(turn.text ? [{type: 'text', text: turn.text}] : []),
          ...turn.calls.map((call, index) => ({type: 'tool_use', id: `toolu_${ids}_${index}`, name: call.name, input: call.input})),
        ];
        const stopReason = answer === 'refusal' ? 'refusal' : turn.calls.length ? 'tool_use' : 'end_turn';
        const billed = {input_tokens: usage.input ?? 900, output_tokens: usage.output ?? 120, cache_read_input_tokens: usage.cacheRead ?? 0, cache_creation_input_tokens: usage.cacheWrite ?? 0};
        if (body.stream) return stream(res, `msg_${ids}`, model, content, stopReason, billed, answer !== 'refusal' && 'calls' in answer ? {holdAfter: answer.holdAfter, cut: answer.cut} : {});
        return send(res, 200, {id: `msg_${ids}`, type: 'message', role: 'assistant', model, content, stop_sequence: null, stop_reason: stopReason, usage: billed});
      }
      const usage = typeof answer === 'object' ? answer.usage ?? {} : {};
      const model = (typeof answer === 'object' ? answer.model : undefined) ?? body.model;
      ids += 1;
      const content = answer === 'no_tool'
        ? [{type: 'text', text: 'I think this email is an FYI.'}]
        : [{type: 'tool_use', id: `toolu_${ids}`, name: toolName, input: answer === 'broken_arguments' ? 'lane: fyi' : (answer as {tool: unknown}).tool}];
      return send(res, 200, {
        id: `msg_${ids}`, type: 'message', role: 'assistant', model, content, stop_reason: answer === 'no_tool' ? 'end_turn' : 'tool_use', stop_sequence: null,
        usage: {input_tokens: usage.input ?? 900, output_tokens: usage.output ?? 120, cache_read_input_tokens: usage.cacheRead ?? 0, cache_creation_input_tokens: usage.cacheWrite ?? 0},
      });
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = () => new Promise<void>(resolve => {
    for (const res of hanging.splice(0)) res.destroy();
    server.closeAllConnections();
    server.close(() => resolve());
  });
  onTestFinished(close);
  return {
    endpoints: {anthropic: base},
    requests,
    answer(next: Handler) {
      handler = next;
    },
    /** The intent check's requests, and how it answers them ("asked" until told). */
    intents,
    intent(next: Handler) {
      intentHandler = next;
    },
    /** Resolves once a streamed turn is held part way (`holdAfter`). */
    paused: () => pausing,
    /** Lets the held turn go on to its end. */
    release() {
      const go = held;
      held = null;
      pausing = new Promise<void>(resolve => (pausedNow = resolve));
      go?.();
    },
    /** Resolves once Setpoint drops a held stream before its end. */
    dropped: () => dropping,
    close,
  };
}
