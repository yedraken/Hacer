// Inline confirmation cards (§4.2, A16, A21): stay at the top of the list until answered,
// survive restarts, and never time out. One store, several kinds.
import { localDb } from '../storage/db';

export type Card =
  | { kind: 'event'; id: string; path: string; taskId: string; title: string; when: string; auto?: boolean; added?: string }
  | { kind: 'repeat'; id: string; path: string; taskId: string; title: string; rec: string; reason: 'words' | 'ai' | 'history' }
  | { kind: 'delegated'; id: string; path: string; taskId: string; title: string }
  | { kind: 'rollover'; id: string; date: string; paths: string[] }
  | { kind: 'evening'; id: string; date: string }
  | { kind: 'when'; id: string; path: string; taskId: string; title: string; options: { label: string; due: string }[] }
  | { kind: 'countdown'; id: string; path: string; taskId: string; title: string; date: string }
  | { kind: 'quickdo'; id: string; path: string; taskId: string; title: string };

const KEY = 'cards';
let cards: Card[] = [];
let loaded = false;
const listeners = new Set<(c: Card[]) => void>();

async function load() {
  if (loaded) return;
  loaded = true;
  cards = (await localDb.kv.get<Card[]>(KEY)) ?? [];
  listeners.forEach((l) => l(cards));
}
const save = () => localDb.kv.set(KEY, cards);

export const cardStore = {
  async all(): Promise<Card[]> {
    await load();
    return cards;
  },
  async add(c: Card): Promise<void> {
    await load();
    cards = [...cards.filter((x) => x.id !== c.id), c];
    await save();
    listeners.forEach((l) => l(cards));
  },
  async remove(id: string): Promise<void> {
    await load();
    cards = cards.filter((x) => x.id !== id);
    await save();
    listeners.forEach((l) => l(cards));
  },
  async update(id: string, patch: Partial<Card>): Promise<void> {
    await load();
    cards = cards.map((c) => (c.id === id ? ({ ...c, ...patch } as Card) : c));
    await save();
    listeners.forEach((l) => l(cards));
  },
  subscribe(l: (c: Card[]) => void): () => void {
    listeners.add(l);
    void load().then(() => l(cards));
    return () => void listeners.delete(l);
  },
};
