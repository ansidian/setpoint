// Untrusted HTML (an email, a feed, a page), read only so deep. htmlparser2 keeps its open elements
// in a list whose every change costs more the longer it gets, so a small document of nothing but
// nested tags would hold the server for seconds. Pure: a string in, a document out.
import {DomHandler, Parser} from 'htmlparser2';
import type {Document} from 'domhandler';

/** The deepest element kept, past the 1,000 where an email's text stops (src/providers/mime.ts). */
export const MAX_HTML_DEPTH = 2000;

class BoundedHandler extends DomHandler {
  tooDeep: () => void = () => undefined;

  override onopentag(name: string, attribs: Record<string, string>) {
    // The tag stack holds the document itself too.
    if (this.tagStack.length > MAX_HTML_DEPTH) return this.tooDeep();
    super.onopentag(name, attribs);
  }
}

/** The document, read up to the first element nested past the limit: what came before it is kept, what follows isn't. */
export function parseBounded(html: string, options: {xmlMode?: boolean} = {}): Document {
  const handler = new BoundedHandler(undefined, options);
  const parser = new Parser(handler, options);
  handler.tooDeep = () => parser.pause();
  parser.end(html);
  return handler.root;
}
