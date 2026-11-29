// An email's attachments: 44 px cards, radius 14, 280 wide, with the type's tile (its colour and
// glyph), the name and "PDF · 184 KB". PDF, image and CSV open a preview over the whole window
// above a scrim; Shrink puts it over the reading pane and Expand brings it back. Esc, ×, or a
// click on the scrim closes it. On the phone it's a full-screen sheet with Back and Download. Every card and the preview's head offer Download. A card with no preview is
// one Download link. An invitation (.ics) has Add to calendar. It reads the stored attachment on the
// server into the same review as an import from Calendar. An invitation that can't be read says so
// in place of its size. On the phone the reader stays, and the editor or the review opens over it
// in the full-screen sheet.
//
// On the phone, where the share sheet takes files, Share stands in Download's place on the card and in
// the preview's top bar: the share sheet saves to Files too. It fetches the file, then opens the
// sheet; a cancelled share says nothing.
//
// Attachments aren't kept for reading offline (api/offline.ts): offline, opening, saving or sharing
// one says it needs a connection.
import type {AttachmentOut} from '@setpoint/shared';
import {useEffect, useState} from 'react';
import type {MouseEvent} from 'react';
import {timeZone} from '../api/auth.ts';
import {ApiFailure} from '../api/client.ts';
import {writesRefused} from '../api/live.ts';
import {readIcsAttachment} from '../api/icsImport.ts';
import {attachmentBlob, attachmentUrl} from '../api/mail.ts';
import {attachmentLabel, attachmentType, parseCsv, previewKind} from '../logic/reader.ts';
import type {AttachmentType, PreviewKind} from '../logic/reader.ts';
import type {IconName} from '../ui/glyphs.ts';
import {Icon} from '../ui/Icon.tsx';
import {landIcs} from './calendar/importRun.ts';
import {openContextMenu} from './ContextMenu.tsx';
import {usePhone} from './Phone.tsx';
import {Sheet} from './phone/Sheet.tsx';
import {PreviewSkeleton} from './states/Skeletons.tsx';
import {failureLine, showToast, toastFailure} from './toast.ts';
import {failureText} from '../logic/providerWords.ts';

const CSV_ROWS = 500;

/** Each type's glyph on its tile. The tile's colour is the stylesheet's, by `data-type`. */
export const TYPE_GLYPHS: Record<AttachmentType, IconName> = {
  pdf: 'picture_as_pdf', image: 'image', sheet: 'table_chart', doc: 'description', archive: 'folder_zip', calendar: 'calendar_month', other: 'unknown_document',
};

export function Attachments({messageId, files}: {messageId: number; files: AttachmentOut[]}) {
  const [open, setOpen] = useState<AttachmentOut | null>(null);
  const phone = usePhone();
  const save = (file: AttachmentOut) => (phone && canShareFile(file) ? <Share messageId={messageId} file={file} /> : <Download messageId={messageId} file={file} />);
  if (!files.length) return null;
  return (
    <>
      <div className="attachments" onClickCapture={offlineRefusal} onContextMenuCapture={offlineRefusal}>
        {files.map(file => {
          const kind = previewKind(file);
          const type = attachmentType(file);
          if (type === 'calendar') return <Invitation key={file.id} messageId={messageId} file={file} phone={phone} />;
          const about = (
            <>
              <span className="type"><Icon name={TYPE_GLYPHS[type]} /></span>
              <span className="grow names">
                <span className="ell name selectable" data-find="">{file.filename}</span>
                <span className="size num">{attachmentLabel(file)}</span>
              </span>
            </>
          );
          return kind ? (
            // A right-click offers Preview and Download. A card that's only a Download link keeps the browser's menu for it.
            <div key={file.id} className="attach" data-id={file.id} data-type={type} onContextMenu={event => openContextMenu(event, event.currentTarget, [
              {id: 'preview', label: 'Preview', icon: 'visibility', run: () => setOpen(file)},
              {id: 'download', label: 'Download', icon: 'download', run: () => download(attachmentUrl(messageId, file.id), file.filename)},
            ])}>
              <button type="button" className="open" onClick={() => setOpen(file)}>{about}<span className="look"><Icon name="visibility" size={16} /></span></button>
              {save(file)}
            </div>
          ) : phone && canShareFile(file) ? (
            <div key={file.id} className="attach" data-id={file.id} data-type={type}>{about}<Share messageId={messageId} file={file} /></div>
          ) : (
            <a key={file.id} className="attach" data-id={file.id} data-type={type} href={attachmentUrl(messageId, file.id)} download={file.filename}>{about}<span className="dl"><Icon name="download" size={16} />Download</span></a>
          );
        })}
      </div>
      {open && <Preview key={open.id} messageId={messageId} file={open} kind={previewKind(open)!} phone={phone} onClose={() => setOpen(null)} />}
    </>
  );
}

/**
 * An .ics card: Add to calendar reads it on the server and lands where a file from Calendar would
 * (landIcs: the editor's draft, the review, or the toast when there's nothing to import). A file
 * that can't be read says so in place of its size, in the parser's words.
 */
function Invitation({messageId, file, phone}: {messageId: number; file: AttachmentOut; phone: boolean}) {
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const add = () => {
    if (reading) return;
    setReading(true);
    setProblem(null);
    readIcsAttachment(messageId, file.id).then(read => {
      setReading(false);
      landIcs(file.filename, read, timeZone(), {stay: phone});
    }, (error: unknown) => {
      setReading(false);
      setProblem(error instanceof ApiFailure && error.code === 'invalid_input' ? error.message : failureLine(`Failed to read ${file.filename}`, error));
    });
  };
  return (
    <div className="attach" data-id={file.id} data-type="calendar" onContextMenu={event => openContextMenu(event, event.currentTarget, [
      {id: 'add', label: 'Add to calendar', icon: 'event', run: add},
      {id: 'download', label: 'Download', icon: 'download', run: () => download(attachmentUrl(messageId, file.id), file.filename)},
    ])}>
      <span className="type"><Icon name="calendar_month" /></span>
      <span className="grow names">
        <span className="ell name selectable" data-find="">{file.filename}</span>
        {problem ? <span className="size problem" role="alert">{problem}</span> : <span className="size num">{attachmentLabel(file)}</span>}
      </span>
      <button type="button" className="dl" disabled={reading} aria-busy={reading || undefined} onClick={add}><Icon name="event" size={16} />Add to calendar</button>
      <Download messageId={messageId} file={file} />
    </div>
  );
}

/** Offline, any of the cards' actions says so rather than failing quietly. */
function offlineRefusal(event: MouseEvent) {
  if (!writesRefused()) return;
  event.preventDefault();
  event.stopPropagation();
  showToast('Attachments need a connection', null, 'failed');
}

/** Download from a menu: as the card's own link would. */
function download(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
}

function Download({messageId, file}: {messageId: number; file: AttachmentOut}) {
  return <a className="dl" href={attachmentUrl(messageId, file.id)} download={file.filename}><Icon name="download" size={16} />Download</a>;
}

/** Whether the share sheet takes this attachment as a file: iOS's Safari and the installed app do. */
export function canShareFile(file: AttachmentOut): boolean {
  if (typeof navigator.canShare !== 'function') return false;
  try {
    return navigator.canShare({files: [new File([], file.filename, {type: file.mime_type})]});
  } catch {
    return false;
  }
}

// The last file fetched to share, so a second tap shares it at once: iOS refuses the sheet when the
// fetch outlasts the tap's permission to open it.
let fetched: {key: string; file: File} | null = null;

/** Fetches the attachment and opens the share sheet with it. Cancelling the sheet says nothing. */
export async function shareAttachment(messageId: number, file: AttachmentOut) {
  const key = `${messageId}:${file.id}`;
  let shared: File;
  try {
    if (fetched?.key !== key) {
      const blob = await attachmentBlob(messageId, file.id);
      fetched = {key, file: new File([blob], file.filename, {type: blob.type || file.mime_type})};
    }
    shared = fetched.file;
  } catch (error) {
    toastFailure(`Failed to share ${file.filename}`)(error);
    return;
  }
  try {
    await navigator.share({files: [shared]});
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    const why = error instanceof DOMException && error.name === 'NotAllowedError' ? 'Tap Share again.' : error instanceof Error ? error.message : String(error);
    showToast(failureText(`Failed to share ${file.filename}`, why), null, 'failed');
  }
}

function Share({messageId, file}: {messageId: number; file: AttachmentOut}) {
  return <button type="button" className="dl" onClick={() => void shareAttachment(messageId, file)}><Icon name="open_in_new" size={16} />Share</button>;
}

type Loaded = {state: 'loading'} | {state: 'failed'; message: string} | {state: 'ready'; url: string; rows: string[][] | null};

/**
 * The preview: over the reading pane, or expanded over the whole window; on the phone a full-screen
 * sheet with Back and Download. Each preview opens expanded.
 */
function Preview({messageId, file, kind, phone, onClose}: {messageId: number; file: AttachmentOut; kind: PreviewKind; phone: boolean; onClose: () => void}) {
  const [loaded, setLoaded] = useState<Loaded>({state: 'loading'});
  const [expanded, setExpanded] = useState(true);

  useEffect(() => {
    let url: string | null = null;
    let live = true;
    attachmentBlob(messageId, file.id).then(async blob => {
      const rows = kind === 'csv' ? parseCsv(await blob.text(), CSV_ROWS) : null;
      url = URL.createObjectURL(kind === 'pdf' ? new Blob([blob], {type: 'application/pdf'}) : blob);
      if (live) setLoaded({state: 'ready', url, rows});
    }, (error: Error) => live && setLoaded({state: 'failed', message: error.message}));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [messageId, file.id, kind]);

  // Esc closes the preview first, before the reader. The phone's sheet has its own.
  useEffect(() => {
    if (phone) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose, phone]);

  const body = (
    <div className="preview-body">
        {loaded.state === 'loading' && <PreviewSkeleton />}
        {loaded.state === 'failed' && <div className="preview-line">{failureText('Failed to load the preview', loaded.message)}</div>}
        {loaded.state === 'ready' && kind === 'pdf' && <iframe className="preview-pdf" title={file.filename} src={loaded.url} />}
        {loaded.state === 'ready' && kind === 'image' && <img className="preview-image" alt={file.filename} src={loaded.url} />}
        {loaded.state === 'ready' && kind === 'csv' && (
          <table className="preview-csv">
            <tbody>
              {loaded.rows!.map((row, index) => <tr key={index}>{row.map((cell, at) => <td key={at}>{cell}</td>)}</tr>)}
            </tbody>
          </table>
        )}
    </div>
  );
  if (phone) {
    return (
      <Sheet title={file.filename} back="Back" onClose={onClose} action={canShareFile(file)
        ? {label: 'Share', onClick: () => void shareAttachment(messageId, file)}
        : {label: 'Download', onClick: () => download(attachmentUrl(messageId, file.id), file.filename)}}>
        <div className="ph-preview">{body}</div>
      </Sheet>
    );
  }
  const size = expanded ? 'Shrink' : 'Expand';
  return (
    <>
      {expanded && <div className="preview-scrim" onClick={onClose} />}
      <div className={`attach-preview pop${expanded ? ' expanded' : ''}`} role="dialog" aria-label={`Preview of ${file.filename}`}>
        <div className="preview-head">
          <span className="ell grow">{file.filename}</span>
          <span className="ink3 num">{attachmentLabel(file)}</span>
          <button type="button" className="ibtn sm" aria-label={size} data-tip={size} onClick={() => setExpanded(!expanded)}>
            <Icon name={expanded ? 'close_fullscreen' : 'open_in_full'} size={16} />
          </button>
          <Download messageId={messageId} file={file} />
          <button type="button" className="ibtn sm" aria-label="Close preview" onClick={onClose}><Icon name="close" size={16} /></button>
        </div>
        {body}
      </div>
    </>
  );
}
