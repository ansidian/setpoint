// The server's answer to a question, as POST /api/alfred/ask streams it (server-sent events), for
// checks that fake the server at fetch. `heldAsk` sends each event when the check says, and ends
// the stream when it does.
import type {AskEvent} from '@setpoint/shared';

const encoded = (event: AskEvent) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);

/** A stream of these events, then its end. */
export const askStream = (...events: AskEvent[]) => new Response(new ReadableStream<Uint8Array>({
  start(controller) {
    for (const event of events) controller.enqueue(encoded(event));
    controller.close();
  },
}), {status: 200, headers: {'content-type': 'text/event-stream'}});

/** A stream the check writes to: `send` an event, `end` it. */
export function heldAsk() {
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
    },
  }), {status: 200, headers: {'content-type': 'text/event-stream'}});
  return {
    response,
    send: (event: AskEvent) => stream!.enqueue(encoded(event)),
    end: () => stream!.close(),
  };
}
