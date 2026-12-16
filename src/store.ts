/** Tiny global store with undo history and debounced IndexedDB persistence. */
import { useEffect, useState } from 'preact/hooks';
import type { Game } from './types';
import * as idb from './data/db';

type Listener = () => void;
let game: Game | null = null;
const undoStack: Game[] = [];
const redoStack: Game[] = [];
const listeners = new Set<Listener>();
let saveTimer: any;

export function getGame() {
  return game;
}

function emit() {
  listeners.forEach((l) => l());
}

export function setGame(g: Game | null) {
  game = g;
  undoStack.length = 0;
  redoStack.length = 0;
  if (g) localStorage.setItem('currentGame', g.id);
  else localStorage.removeItem('currentGame');
  persist();
  emit();
}

/** Apply a mutation to a cloned draft; the previous state goes on the undo stack. */
export function act(fn: (g: Game) => void) {
  if (!game) return;
  const draft = structuredClone(game);
  fn(draft);
  draft.updatedAt = Date.now();
  undoStack.push(game);
  if (undoStack.length > 80) undoStack.shift();
  redoStack.length = 0;
  game = draft;
  persist();
  emit();
}

export function undo() {
  const prev = undoStack.pop();
  if (!prev || !game) return;
  redoStack.push(game);
  game = prev;
  persist();
  emit();
}
export function redo() {
  const next = redoStack.pop();
  if (!next || !game) return;
  undoStack.push(game);
  game = next;
  persist();
  emit();
}
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (game) idb.put('games', game.id, game);
  }, 300);
}

export async function restore(): Promise<Game | null> {
  const id = localStorage.getItem('currentGame');
  if (!id) return null;
  const g = await idb.get<Game>('games', id);
  if (g && !g.ended) { game = g; emit(); return g; }
  return null;
}

export function useGame(): Game | null {
  const [, set] = useState(0);
  useEffect(() => {
    const l = () => set((x) => x + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return game;
}

// ── lightweight toast bus ──
type Toast = { id: number; text: string; kind: 'ok' | 'warn' | 'info'; action?: { label: string; fn: () => void } };
let toasts: Toast[] = [];
const toastL = new Set<Listener>();
export function toast(text: string, kind: Toast['kind'] = 'info', action?: Toast['action']) {
  const t = { id: Math.random(), text, kind, action };
  toasts = [...toasts, t];
  toastL.forEach((l) => l());
  setTimeout(() => { toasts = toasts.filter((x) => x !== t); toastL.forEach((l) => l()); }, action ? 5000 : 2600);
}
export function useToasts() {
  const [, set] = useState(0);
  useEffect(() => {
    const l = () => set((x) => x + 1);
    toastL.add(l);
    return () => void toastL.delete(l);
  }, []);
  return toasts;
}
