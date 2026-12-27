// The admin app's header, as on the desk (web/admin.html): Back to board, then the buttons the desk uses most
// (New ticket, Estimate, Bill history, Monthly Tax Gross Income) big and first, and everything else in the ☰ menu. The menu opens under its button;
// Escape (focus back on the button), a click outside it, or picking something closes it.
import { useEffect, useId, useRef, useState } from 'react';
import { useShopName } from './lib/useDocumentTitle';

const Svg = ({ d }: { d: string[] }) => (
  <svg aria-hidden="true" viewBox="0 0 24 24">
    {d.map((p) => (
      <path key={p} d={p} />
    ))}
  </svg>
);

export const MENU_LINKS = [
  { href: '/estimates', label: 'Saved estimates' },
  { href: '/settings', label: 'Shop settings' },
  { href: '/people', label: 'People' },
  { href: '/audit', label: 'Audit log' },
  { href: '/admin#deleted', label: 'Deleted' },
] as const;

function Menu({ path }: { path: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('click', click);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('click', click);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <div className="menu" ref={box}>
      <button
        ref={button}
        type="button"
        className="icon"
        aria-label="Menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        <Svg d={['M4 7h16', 'M4 12h16', 'M4 17h16']} />
      </button>
      <div id={id} className="menu-panel" hidden={!open}>
        {MENU_LINKS.map((l) => (
          <a key={l.href} className="btn" href={l.href} aria-current={l.href === path ? 'page' : undefined}>
            {l.label}
          </a>
        ))}
        <form method="post" action="/logout">
          <button type="submit">Sign out</button>
        </form>
      </div>
    </div>
  );
}

export function AppHeader({ path }: { path: string }) {
  const shop = useShopName();
  return (
    <header className="top">
      <a className="back" href="/admin">
        <Svg d={['M15 5l-7 7 7 7']} />
        Back to board
      </a>
      {shop && <span className="shop-name">{shop}</span>}
      <div className="tools">
        <a className="btn hero" href="/admin#new">
          <Svg d={['M12 5v14', 'M5 12h14']} />
          New ticket
        </a>
        <a className="btn hero2 estimate" href="/admin#new-estimate">
          <Svg d={['M12 5v14', 'M5 12h14']} />
          Estimate
        </a>
        <a className="btn hero2" href="/bills" aria-current={path === '/bills' ? 'page' : undefined}>
          <Svg d={['M7 3h10v18l-2.5-2-2.5 2-2.5-2L7 21z', 'M10 8h4', 'M10 12h4']} />
          Bill history
        </a>
        <a className="btn hero2 tax" href="/tax-report" aria-current={path === '/tax-report' ? 'page' : undefined}>
          <Svg d={['M12 5v14', 'M5 12h14']} />
          Monthly Tax Gross Income
        </a>
        <Menu path={path} />
      </div>
    </header>
  );
}
