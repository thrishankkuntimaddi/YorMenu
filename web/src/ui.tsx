import { createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode } from 'react';
import { Scene } from './scenes';

type Toast = { id: number; text: string; kind: 'info' | 'ok' | 'err' | 'alert'; onClick?: () => void };
const ToastCtx = createContext<(text: string, kind?: Toast['kind'], onClick?: () => void) => void>(() => {});
let globalPush: ((text: string, kind?: Toast['kind']) => void) | null = null;
/** Show a toast from code outside a component (e.g. print helpers). */
export function showToast(text: string, kind: Toast['kind'] = 'info') { globalPush?.(text, kind); }

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast['kind'] = 'info', onClick?: () => void) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind, onClick }]);
    // Long enough to read: an error may carry instructions.
    const ms = kind === 'err' ? Math.min(20_000, Math.max(6000, text.length * 70)) : kind === 'alert' ? 7000 : 3500;
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms);
  }, []);
  globalPush = push;
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts no-print" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} onClick={() => { t.onClick?.(); setToasts((x) => x.filter((y) => y.id !== t.id)); }}>
            <span className="toast-text">{t.text}</span>
            <button className="toast-x" aria-label="Close" onClick={(e) => { e.stopPropagation(); setToasts((x) => x.filter((y) => y.id !== t.id)); }}>✕</button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

export function Modal({ title, onClose, children, footer, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head"><h2>{title}</h2><button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** Wrap an async action: shows errors as toasts and tracks busy state. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, okText?: string): Promise<T | undefined> => {
    setBusy(true);
    try {
      const r = await fn();
      if (okText) toast(okText, 'ok');
      return r;
    } catch (e: any) {
      // `shown`: the screen already explains this error in full.
      if (!e?.shown) toast(e?.message ?? 'Something went wrong', 'err');
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return { busy, run };
}

/**
 * Load data once and expose a reload function.
 * Many devices send "something changed" signals, often several in a row. Reloads asked for
 * while one is running are merged into a single follow-up load, and an answer is only shown
 * if it is still the newest one (so an old, slow answer never replaces a fresh one).
 */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const state = useRef({ running: null as Promise<void> | null, again: false, gen: 0, alive: true });

  const reload = useCallback((): Promise<void> => {
    const s = state.current;
    if (s.running) { s.again = true; return s.running; }
    const gen = s.gen;
    const run = async () => {
      do {
        s.again = false;
        try {
          const v = await fn();
          if (s.alive && gen === s.gen) { setData(v); setError(null); }
        } catch (e: any) {
          if (s.alive && gen === s.gen) setError(e?.message ?? 'Failed to load');
        }
      } while (s.again && s.alive && gen === s.gen);
    };
    s.running = run().finally(() => { if (s.gen === gen) s.running = null; });
    return s.running;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    const s = state.current;
    // New inputs (e.g. another order id): anything still loading for the old ones is ignored.
    s.gen++; s.running = null; s.again = false; s.alive = true;
    reload();
    return () => { s.alive = false; };
  }, [reload]);
  return { data, error, reload, setData };
}

export function Loading({ error }: { error?: string | null }) {
  if (error) return <div className="empty"><span className="err">{error}</span></div>;
  return <Scene kind="cooking" big text="Loading…" />;
}

/** Tiny ticking hook so "12 min" labels stay fresh. */
export function useTick(ms = 30000) {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t); }, [ms]);
}

export function VegMark({ veg }: { veg: number | boolean }) {
  return <span className={`veg ${veg ? '' : 'non'}`} title={veg ? 'Veg' : 'Non-veg'} />;
}

export function PromptModal({ title, label, placeholder, confirmText = 'OK', danger, onSubmit, onClose, required = true }: {
  title: string; label: string; placeholder?: string; confirmText?: string; danger?: boolean; required?: boolean;
  onSubmit: (value: string) => void | Promise<void>; onClose: () => void;
}) {
  const [v, setV] = useState('');
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Back</button>
      <button className={`btn ${danger ? 'primary' : 'dark'}`} disabled={required && !v.trim()} onClick={() => onSubmit(v)}>{confirmText}</button>
    </>}>
      <label>{label}<input autoFocus value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (!required || v.trim()) && onSubmit(v)} /></label>
    </Modal>
  );
}
