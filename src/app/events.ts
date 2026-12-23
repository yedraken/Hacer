// Tiny typed event bus for UI feedback (snackbar).
export interface SnackbarEvent {
  id: number;
  message: string;
  action?: { label: string; run: () => void };
  /** A quick question underneath ("How long did it take?"). Stays up a little longer. */
  ask?: { question: string; options: { label: string; run: () => void }[] };
  /** Same key replaces the visible snackbar in place (e.g. "triaging…" → "5 min"). */
  key?: string;
}

type Listener = (e: SnackbarEvent) => void;
const listeners = new Set<Listener>();
let nextId = 1;

export function showSnackbar(e: Omit<SnackbarEvent, 'id'>): void {
  const ev = { ...e, id: nextId++ };
  listeners.forEach((l) => l(ev));
}

export function onSnackbar(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
