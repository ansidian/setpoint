// A phone header's title as a menu: "Title ▾" opens a short menu under it (the Inbox's views, News's
// sections), each row with an optional count and the current one checked, apart by dividers. A
// `command` row (the Inbox's Settings) goes somewhere rather than being one of the choices. A row can
// carry a × of its own (`close`: Alfred's open chats), which leaves the menu open. A choice closes it,
// as do Esc and a tap anywhere else, which the tap spends: it opens nothing under it. Its Esc comes
// before a sheet's under it, so Esc closes the menu first.
import {useEffect, useRef, useState} from 'react';
import {Icon} from '../../ui/Icon.tsx';
import {placeMenu} from '../../ui/popover.ts';

export type TitleMenuRow = {key?: string; label: string; count?: number; checked?: boolean; command?: boolean; onChoose: () => void; close?: {label: string; run: () => void}} | 'divider';

/** The header's title (`hd-title`) and its menu of `rows`. */
export function TitleMenu({title, rows}: {title: string; rows: TitleMenuRow[]}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
      button.current?.focus({preventScroll: true});
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open]);
  const choice = (row: Exclude<TitleMenuRow, 'divider'>) => (
    <button key={row.key ?? row.label} className="menu-i" type="button" role={row.command ? 'menuitem' : 'menuitemradio'} aria-checked={row.command ? undefined : row.checked ?? false} onClick={() => {
      setOpen(false);
      row.onChoose();
    }}>
      <span className="ell">{row.label}</span>
      {row.count !== undefined && <span className="ph-title-count num">{row.count}</span>}
      {!row.command && <Icon name="check" size={16} className="ph-title-check" />}
    </button>
  );
  return (
    <div className="hd-title ph-title">
      {/* The page's heading, as the plain title is. */}
      <h1 className="ph-title-h">
        <button ref={button} className="ph-title-btn" type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="ell">{title}</span><Icon name="expand_more" size={18} />
        </button>
      </h1>
      {open && (
        <>
          <div className="ph-title-catch" onClick={() => setOpen(false)} />
          <div ref={placeMenu} className="pop menu ph-title-pop" role="menu" aria-label={title}>
            {rows.map((row, index) => (row === 'divider'
              ? <div key={`divider-${index}`} className="menu-sep" role="separator" />
              : row.close ? (
                // A row with its own ×: the two side by side.
                <div key={row.key ?? row.label} className="ph-title-row" role="none">
                  {choice(row)}
                  <button className="ph-title-x" type="button" aria-label={row.close.label} onClick={row.close.run}><Icon name="close" size={16} /></button>
                </div>
              ) : choice(row)))}
          </div>
        </>
      )}
    </div>
  );
}
