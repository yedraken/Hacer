// Notes and [[wiki links]] (A14). A Markdown file without a `status` key is a note.
import { isGoalPath } from './goals';
import { bodyOf, isTaskContent } from './frontmatter';
import { areaOf, projectOf } from './paths';

export interface Note {
  path: string;
  title: string;
  project: string;
  body: string;
}

export function noteTitle(path: string, content: string): string {
  const h = /^#\s+(.+)$/m.exec(bodyOf(content));
  if (h) return h[1].trim();
  const fm = /^title:\s*["']?(.+?)["']?\s*$/m.exec(content.split(/\n---/)[0] ?? '');
  return fm?.[1] ?? path.split('/').pop()!.replace(/\.md$/i, '');
}

export function isNoteFile(path: string, content: string): boolean {
  const a = areaOf(path);
  return path.toLowerCase().endsWith('.md') && (a === 'inbox' || a === 'project' || a === 'legacy') && !isTaskContent(content) && !isGoalPath(path);
}

export function toNote(path: string, content: string): Note {
  return { path, title: noteTitle(path, content), project: projectOf(path), body: bodyOf(content) };
}

export interface WikiLink {
  raw: string;
  target: string;
  alias: string | null;
  heading: string | null;
  index: number;
}

const LINK = /\[\[([^\]|#\n]+)(?:#([^\]|\n]+))?(?:\|([^\]\n]+))?\]\]/g;

export function parseLinks(text: string): WikiLink[] {
  const out: WikiLink[] = [];
  for (const m of text.matchAll(LINK)) out.push({ raw: m[0], target: m[1].trim(), heading: m[2]?.trim() ?? null, alias: m[3]?.trim() ?? null, index: m.index ?? 0 });
  return out;
}

export interface Linkable {
  path: string;
  title: string;
  project: string;
}

/** Same project first, then anywhere; several matches → all of them (the UI shows a picker). */
export function resolveLink(target: string, items: Linkable[], fromProject: string): Linkable[] {
  const t = target.toLowerCase();
  const all = items.filter((i) => i.title.toLowerCase() === t);
  const same = all.filter((i) => i.project === fromProject);
  return same.length ? same : all;
}

/** target title (lower-case) → paths of files that link to it. */
export function backlinkIndex(files: { path: string; text: string }[]): Map<string, string[]> {
  const idx = new Map<string, string[]>();
  for (const f of files)
    for (const l of parseLinks(f.text)) {
      const k = l.target.toLowerCase();
      const list = idx.get(k) ?? [];
      if (!list.includes(f.path)) list.push(f.path);
      idx.set(k, list);
    }
  return idx;
}

/** Autocomplete after typing "[[". */
export function linkSuggestions(prefix: string, items: Linkable[], n = 8): Linkable[] {
  const p = prefix.toLowerCase();
  return items
    .filter((i) => i.title.toLowerCase().includes(p))
    .sort((a, b) => Number(!a.title.toLowerCase().startsWith(p)) - Number(!b.title.toLowerCase().startsWith(p)) || a.title.localeCompare(b.title))
    .slice(0, n);
}

export function newNoteContent(title: string): string {
  return `# ${title}\n\n`;
}
