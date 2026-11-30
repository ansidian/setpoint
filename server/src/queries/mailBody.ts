// An email's HTML body as its own page, and an attachment's bytes, for the reader. The body page
// carries its own policy, so the sandboxed frame that loads it by `src` doesn't inherit the app's.
// Remote images load (https only) when the remote-content rule allows it, or when the user pressed
// Show. Otherwise they're placeholders and nothing leaves the page.
import {and, eq} from 'drizzle-orm';
import {mailSourceId} from '../commands/mail.ts';
import * as t from '../db/schema.ts';
import {emailPage, emailPolicy, safeEmail} from '../domain/emailHtml.ts';
import {cidLinks, withInlineImages} from '../domain/inlineImages.ts';
import {withoutQuotedHistory} from '../domain/quotedHistory.ts';
import {notFound} from '../errors.ts';
import {inlineImagesFromSource} from '../providers/mime.ts';
import {ProviderError} from '../sync/errors.ts';
import type {Store} from '../store.ts';
import type {SyncEngine} from '../sync/engine.ts';
import {messageDetail} from './mail.ts';

export interface BodyPage {
  html: string;
  policy: string;
  load: boolean;
}

/**
 * The body page, with images when `images` says so, or, when it's null, when the rule allows them.
 * `phone` is the phone's reader, whose card gives a text-like email no room of its own.
 */
export async function messageBody(store: Store, engine: SyncEngine | null, messageId: number, images: boolean | null, fold = false, phone = false): Promise<BodyPage> {
  const message = messageDetail(store, messageId);
  if (!message.body_html) throw notFound('That email has no HTML body.');
  const load = images ?? message.remote_content.load;
  // Folded, the email without its quoted history, or in full when it has none.
  const folded = fold ? withoutQuotedHistory(message.body_html) ?? message.body_html : message.body_html;
  // Hidden images are placeholders, so its pictures are read only when they show.
  const html = load ? await withPictures(store, engine, message.id, folded) : folded;
  return {html: emailPage(safeEmail(html, load), phone), policy: emailPolicy(load), load};
}

/**
 * The HTML with its `cid:` pictures as data, read from the email's source through its account
 * (src/domain/inlineImages.ts). As it was when it links none, or when nothing serves the source:
 * the email still shows, without those pictures.
 */
export async function withPictures(store: Store, engine: Pick<SyncEngine, 'emailSource'> | null, messageId: number, html: string): Promise<string> {
  if (!engine || !cidLinks(html).size) return html;
  const row = store.db.select({providerId: t.messages.providerId, accountId: t.messages.accountId}).from(t.messages).where(eq(t.messages.id, messageId)).get();
  const sourceId = row ? mailSourceId(store, row.accountId) : null;
  if (!row || sourceId === null) return html;
  try {
    const source = await engine.emailSource(sourceId, {providerId: row.providerId});
    return source ? withInlineImages(html, await inlineImagesFromSource(source)) : html;
  } catch (error) {
    if (error instanceof ProviderError) return html;
    throw error;
  }
}

/** Types the browser may show as themselves (the previews'). Anything else downloads as bytes. */
const SHOWN_AS_IS = /^(application\/pdf|image\/(png|jpeg|gif|webp)|text\/csv)$/;

export interface AttachmentFile {
  content: Buffer;
  contentType: string;
  disposition: string;
}

/** RFC 6266's filename and filename*, so any name survives. */
export function contentDisposition(kind: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

/** An attachment's bytes, through its account's adapter. */
export async function attachmentFile(store: Store, engine: SyncEngine | null, messageId: number, attachmentId: number): Promise<AttachmentFile> {
  const row = store.db.select({
    providerId: t.attachments.providerId, filename: t.attachments.filename, mimeType: t.attachments.mimeType,
    messageProviderId: t.messages.providerId, accountId: t.messages.accountId,
  }).from(t.attachments).innerJoin(t.messages, eq(t.messages.id, t.attachments.messageId))
    .where(and(eq(t.attachments.id, attachmentId), eq(t.attachments.messageId, messageId))).get();
  if (!row) throw notFound('No such attachment.');
  const sourceId = mailSourceId(store, row.accountId);
  if (!engine || sourceId === null) throw notFound('Nothing serves this account\'s attachments in this Setpoint.');
  const bytes = await engine.attachment(sourceId, {providerId: row.messageProviderId}, row.providerId);
  if (!bytes) throw notFound('The provider no longer has that attachment.');
  const type = (bytes.mimeType || row.mimeType).toLowerCase();
  const shown = SHOWN_AS_IS.test(type);
  return {content: bytes.content, contentType: shown ? type : 'application/octet-stream', disposition: contentDisposition(shown ? 'inline' : 'attachment', row.filename)};
}
