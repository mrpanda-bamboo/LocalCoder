// Shared UI primitives: popover menus, switches, modals, tooltips, toasts. Styled like Claude's own controls.
import { Check, ChevronRight, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function useClickOutside(ref: React.RefObject<HTMLElement | null>, onOutside: () => void, active = true) {
  useEffect(() => {
    if (!active) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside();
    };
    const k = (e: KeyboardEvent) => e.key === "Escape" && onOutside();
    window.addEventListener("mousedown", h, true);
    window.addEventListener("keydown", k);
    return () => {
      window.removeEventListener("mousedown", h, true);
      window.removeEventListener("keydown", k);
    };
  }, [active, onOutside]);
}

type Placement = "bottom-start" | "bottom-end" | "top-start" | "top-end" | "right-start";

/** A floating panel anchored to an element, rendered in a portal so overflow containers never clip it. */
export function Popover({
  anchor,
  open,
  onClose,
  placement = "bottom-start",
  children,
  className = "",
  width,
}: {
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  placement?: Placement;
  children: ReactNode;
  className?: string;
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useClickOutside(
    ref,
    useCallback(() => onClose(), [onClose]),
    open,
  );
  useLayoutEffect(() => {
    if (!open || !anchor || !ref.current) return;
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const p = ref.current!.getBoundingClientRect();
      const gap = 6;
      let left = placement.endsWith("end") ? a.right - p.width : placement === "right-start" ? a.right + gap : a.left;
      let top = placement.startsWith("top") ? a.top - p.height - gap : placement === "right-start" ? a.top : a.bottom + gap;
      if (top + p.height > innerHeight - 8) top = Math.max(8, a.top - p.height - gap);
      if (top < 8) top = Math.min(innerHeight - p.height - 8, a.bottom + gap);
      left = Math.max(8, Math.min(left, innerWidth - p.width - 8));
      setPos({ left, top });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(ref.current);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open, anchor, placement]);
  if (!open) return null;
  return createPortal(
    <div ref={ref} className={`popover ${className}`} style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width }} onMouseDown={(e) => e.stopPropagation()}>
      {children}
    </div>,
    document.body,
  );
}

export interface MenuEntry {
  label?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  shortcut?: string;
  onClick?: () => void;
  /** renders a right-side control instead of a check (e.g. a Switch) */
  trailing?: ReactNode;
  keepOpen?: boolean;
  divider?: boolean;
  header?: string;
}

export function MenuList({ items, onClose }: { items: MenuEntry[]; onClose: () => void }) {
  const [sel, setSel] = useState(-1);
  const ref = useRef<HTMLDivElement>(null);
  const actionable = items.map((it, i) => (!it.divider && !it.header && !it.disabled ? i : -1)).filter((i) => i >= 0);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const cur = actionable.indexOf(sel);
        const next = e.key === "ArrowDown" ? actionable[(cur + 1) % actionable.length] : actionable[(cur - 1 + actionable.length) % actionable.length];
        setSel(next);
      }
      if (e.key === "Enter" && sel >= 0) {
        e.preventDefault();
        const it = items[sel];
        it.onClick?.();
        if (!it.keepOpen) onClose();
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [sel, items]);
  return (
    <div className="menu" ref={ref} role="menu">
      {items.map((it, i) =>
        it.divider ? (
          <div key={i} className="menu-divider" />
        ) : it.header ? (
          <div key={i} className="menu-header">
            {it.header}
          </div>
        ) : (
          // a row with its own control (a Switch is a button) cannot itself be a button
          <MenuRow
            key={i}
            as={it.trailing ? "div" : "button"}
            role="menuitem"
            tabIndex={it.trailing ? -1 : undefined}
            aria-disabled={it.disabled || undefined}
            className={`menu-item ${it.danger ? "danger" : ""} ${sel === i ? "sel" : ""}`}
            disabled={it.trailing ? undefined : it.disabled}
            onMouseEnter={() => setSel(i)}
            onClick={() => {
              it.onClick?.();
              if (!it.keepOpen) onClose();
            }}
          >
            {it.icon && <span className="menu-icon">{it.icon}</span>}
            <span className="menu-text">
              <span className="menu-label">{it.label}</span>
              {it.description && <span className="menu-desc">{it.description}</span>}
            </span>
            {it.shortcut && <span className="menu-shortcut">{it.shortcut}</span>}
            {it.trailing ?? (it.checked !== undefined && <span className="menu-check">{it.checked && <Check size={16} />}</span>)}
          </MenuRow>
        ),
      )}
    </div>
  );
}

function MenuRow({ as: Tag, ...rest }: { as: "div" | "button" } & React.HTMLAttributes<HTMLElement> & { disabled?: boolean }) {
  return <Tag {...(rest as any)} />;
}

/** Button + dropdown menu. */
export function Dropdown({
  button,
  items,
  placement = "bottom-start",
  width,
  className = "",
}: {
  button: (p: { open: boolean; toggle: () => void; ref: (el: HTMLElement | null) => void }) => ReactNode;
  items: MenuEntry[] | (() => MenuEntry[]);
  placement?: Placement;
  width?: number;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      {button({ open, toggle: () => setOpen((o) => !o), ref: setAnchor })}
      <Popover anchor={anchor} open={open} onClose={close} placement={placement} width={width} className={className}>
        <MenuList items={typeof items === "function" ? items() : items} onClose={close} />
      </Popover>
    </>
  );
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`switch ${checked ? "on" : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
    >
      <span className="knob" />
    </button>
  );
}

export function Modal({ title, onClose, children, width = 520, footer }: { title?: ReactNode; onClose: () => void; children: ReactNode; width?: number; footer?: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return createPortal(
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal" style={{ width }} onMouseDown={(e) => e.stopPropagation()}>
        {title !== undefined && (
          <div className="modal-head">
            <h2>{title}</h2>
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        )}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Hover tooltip (portal, so it is never clipped). */
export function Tip({ text, children, side = "bottom", delay = 350 }: { text: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right"; delay?: number }) {
  const [show, setShow] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const t = useRef<any>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: -9999, top: -9999 });
  useLayoutEffect(() => {
    if (!show || !rect || !tipRef.current) return;
    const p = tipRef.current.getBoundingClientRect();
    let left = side === "left" ? rect.left - p.width - 8 : side === "right" ? rect.right + 8 : rect.left + rect.width / 2 - p.width / 2;
    let top = side === "top" ? rect.top - p.height - 8 : side === "bottom" ? rect.bottom + 8 : rect.top + rect.height / 2 - p.height / 2;
    if (top + p.height > innerHeight - 4) top = rect.top - p.height - 8;
    left = Math.max(6, Math.min(left, innerWidth - p.width - 6));
    setPos({ left, top: Math.max(4, top) });
  }, [show, rect, side, text]);
  return (
    <span
      ref={ref}
      className="tip-anchor"
      onMouseEnter={() => {
        clearTimeout(t.current);
        t.current = setTimeout(() => {
          setRect(ref.current!.getBoundingClientRect());
          setShow(true);
        }, delay);
      }}
      onMouseLeave={() => {
        clearTimeout(t.current);
        setShow(false);
      }}
      onMouseDown={() => {
        clearTimeout(t.current);
        setShow(false);
      }}
    >
      {children}
      {show &&
        text &&
        createPortal(
          <div ref={tipRef} className="tooltip" style={pos}>
            {text}
          </div>,
          document.body,
        )}
    </span>
  );
}

/** Small toast notifications at the bottom of the window. */
type Toast = { id: number; text: ReactNode; kind?: "error" | "success" | "info" };
const ToastCtx = createContext<(text: ReactNode, kind?: Toast["kind"]) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastHost({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: ReactNode, kind: Toast["kind"] = "info") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 6000 : 3200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      {createPortal(
        <div className="toasts">
          {toasts.map((t) => (
            <div key={t.id} className={`toast ${t.kind}`}>
              {t.text}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastCtx.Provider>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented">
      {options.map((o) => (
        <button key={o.value} className={o.value === value ? "on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Dark custom select (native <select> renders a white Windows popup). */
export function Select<T extends string | number>({
  value,
  options,
  onChange,
  width,
  placement = "bottom-start",
}: {
  value: T;
  options: { value: T; label: ReactNode; description?: ReactNode }[];
  onChange: (v: T) => void;
  width?: number;
  placement?: Placement;
}) {
  const cur = options.find((o) => o.value === value);
  return (
    <Dropdown
      placement={placement}
      width={width}
      items={options.map((o) => ({ label: o.label, description: o.description, checked: o.value === value, onClick: () => onChange(o.value) }))}
      button={({ toggle, ref, open }) => (
        <button ref={ref} className={`select-btn ${open ? "open" : ""}`} onClick={toggle} style={{ minWidth: width ? Math.min(width, 220) : undefined }}>
          <span>{cur?.label ?? String(value)}</span>
          <ChevronRight size={14} className="chev-down" />
        </button>
      )}
    />
  );
}

export function fmtTokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}K`;
  return String(n);
}

export function ago(ts: number) {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ts).toLocaleDateString();
}

export const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** LocalCoder's own mark: a four-point spark (not Claude's starburst). */
export function Logo({ size = 22, animate = false }: { size?: number; animate?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className={animate ? "spark-spin" : ""}>
      <path d="M16 2.5 L19.1 12.9 L29.5 16 L19.1 19.1 L16 29.5 L12.9 19.1 L2.5 16 L12.9 12.9 Z" fill="var(--accent-brand)" />
    </svg>
  );
}

/** Context window sizes are powers of two: 131072 reads as 128K, like LM Studio shows it. */
export function fmtWindow(n: number) {
  return n && n % 1024 === 0 ? `${n / 1024}K` : fmtTokens(n);
}

/** Copy text; navigator.clipboard is missing on phones that open the app over plain http. */
export function copyText(text: string) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  fallbackCopy(text);
  return Promise.resolve();
}
function fallbackCopy(text: string) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:-1000px;opacity:0";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
  } catch {}
  ta.remove();
}
