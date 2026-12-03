// Fictional tasks and projects for Sandbox mode (spec §8). Written once into the sandbox database only.
import { addDaysStr, metaPath, newId, serializeProjectMeta, serializeTask, todayStr, type Task } from '../core';
import type { LocalDb } from '../storage/repo';

type Seed = Partial<Task> & Pick<Task, 'title' | 'project' | 'estimated_minutes' | 'category'>;

function seeds(): Seed[] {
  const today = todayStr();
  return [
    { title: 'Reply to Priya about the venue', project: 'Inbox', estimated_minutes: 5, category: 'Admin', urgency_score: 4, due_date: today, tags: ['@priya'] },
    { title: 'Text the plumber', project: 'Inbox', estimated_minutes: 5, category: 'Admin', urgency_score: 3 },
    { title: 'Do the dishes', project: 'Inbox', estimated_minutes: 15, category: 'Home', urgency_score: 2 },
    { title: 'Draft the quarterly report', project: 'Work', estimated_minutes: 120, category: 'Work', urgency_score: 4, due_date: addDaysStr(2), notes: 'Use last quarter’s template.', subtasks: [ { text: 'Pull the numbers', done: true }, { text: 'Write the summary', done: false } ] },
    { title: 'Book the team offsite', project: 'Work', estimated_minutes: 30, category: 'Work', urgency_score: 3, due_date: addDaysStr(5) },
    { title: 'Learn the basics of Rust', project: 'Learning', estimated_minutes: 60, category: 'Learning', urgency_score: 1, tags: ['rust'] },
    { title: 'Get three removal quotes', project: 'Move house', estimated_minutes: 30, category: 'Errands', urgency_score: 3, id: 'seq001' },
    { title: 'Book the removal van', project: 'Move house', estimated_minutes: 15, category: 'Errands', urgency_score: 3, id: 'seq002' },
    { title: 'Pack the kitchen', project: 'Move house', estimated_minutes: 120, category: 'Home', urgency_score: 2, id: 'seq003' },
  ];
}

export async function seedSandbox(db: LocalDb): Promise<void> {
  if (await db.kv.get<boolean>('sandboxSeeded')) return;
  const now = Date.now();
  for (const s of seeds()) {
    const t = { id: newId(), status: 'todo', urgency_score: 3, tags: [], due_date: null, assignee: 'self', notes: '', subtasks: [], ...s } as Task;
    const path = `/${t.project}/${t.title}.md`;
    await db.files.put({ path, content: serializeTask(t), rev: null, dirty: false, deleted: false, mtime: now });
  }
  await db.files.put({
    path: metaPath('Move house'),
    content: serializeProjectMeta({ flow: 'sequential', order: ['seq001', 'seq002', 'seq003'] }),
    rev: null,
    dirty: false,
    deleted: false,
    mtime: now,
  });
  await db.kv.set('sandboxSeeded', true);
}
