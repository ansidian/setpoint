// An email's inline images: the parts its HTML shows by Content-ID (`<img src="cid:…">`). The
// record keeps the HTML with those links, so a large picture never pushes it past what the record
// keeps (providers/mime.ts). The body page and a forward or quoted reply swap each link for the
// picture's data, read from the email's source when they need it: the sandboxed body frame loads
// nothing but `data:` images, and an outgoing email turns those back into parts of its own
// (outgoingMessage.ts). Pure: strings and bytes in, a string out.
import {bareCid, KEPT_TYPES} from './mailpieces.ts';

/** A picture an email carries for its HTML, by its Content-ID. */
export interface InlineImage {
  mimeType: string;
  content: Buffer;
}

const CID_SRC = /(\ssrc\s*=\s*)(["'])\s*cid:([^"']+)\2/gi;

/** The Content-IDs the HTML shows, bare (src/domain/mailpieces.ts › bareCid). */
export function cidLinks(html: string): Set<string> {
  return new Set([...html.matchAll(CID_SRC)].map(match => bareCid(match[3]!)));
}

/**
 * The HTML with each `cid:` link to a picture in `images` (keyed by bare Content-ID) swapped for its
 * data. A link to a part that isn't there, or isn't a picture the frame shows, is left as it is.
 */
export function withInlineImages(html: string, images: Map<string, InlineImage>): string {
  return html.replace(CID_SRC, (whole, before: string, quote: string, cid: string) => {
    const image = images.get(bareCid(cid));
    const type = image?.mimeType.toLowerCase() === 'image/jpg' ? 'image/jpeg' : image?.mimeType.toLowerCase();
    if (!image || !type || !KEPT_TYPES.has(type)) return whole;
    return `${before}${quote}data:${type};base64,${image.content.toString('base64')}${quote}`;
  });
}
