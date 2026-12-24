// Templates (Inbox → Templates): lists you reuse, like packing for a trip. Adding one makes a fresh
// task in the Inbox with its steps; the template stays as it is.
import { useMemo, useState } from 'react';
import { itemsFromText, taskTemplates, type TaskTemplate } from '../core';
import { useApp } from './ctx';
import { Empty, Sheet, btn, ghost, input, note } from './kit';

type Draft = { path: string | null; name: string; text: string };

const PACKING: Draft = {
  path: null,
  name: 'Packing list',
  text: ['Passport or ID', 'Wallet and cards', 'Keys', 'Phone charger', 'Headphones', 'Medication', 'Toothbrush and toiletries', 'Underwear and socks', 'Tops', 'Bottoms', 'Pyjamas', 'Coat or jacket', 'Shoes'].join('\n'),
};
const draftOf = (t: TaskTemplate): Draft => ({ path: t.path, name: t.name, text: t.items.join('\n') });
const count = (n: number) => `${n} item${n === 1 ? '' : 's'}`;

export function TemplatesSheet({ onClose }: { onClose: () => void }) {
  const { files, rt } = useApp();
  const list = useMemo(() => taskTemplates(files), [files]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [adding, setAdding] = useState(false);

  if (draft) return <Editor key="edit" draft={draft} onBack={() => setDraft(null)} onClose={onClose} />;
  return (
    <Sheet key="list" title="Templates" onClose={onClose} testId="templates">
      {list.length ? (
        <div className="flex flex-col gap-3">
          <p className={note}>Adding one puts a fresh copy in your Inbox. The template stays as it is.</p>
          <ul>
            {list.map((t) => (
              <li key={t.path} className="flex min-h-16 items-center gap-2 border-b border-rule">
                <button type="button" className="min-h-14 min-w-0 flex-1 text-left" aria-label={`Edit ${t.name}`} onClick={() => setDraft(draftOf(t))}>
                  <span className="block truncate text-[16px] text-ink">{t.name}</span>
                  <span className="block text-[13px] text-pencil">{count(t.items.length)} · tap to edit</span>
                </button>
                <button
                  type="button"
                  className={`${btn} shrink-0`}
                  aria-label={`Add ${t.name} to Inbox`}
                  disabled={adding || !t.items.length}
                  onClick={() => {
                    setAdding(true); // a double tap adds one, not two
                    void rt.service.addFromTaskTemplate(t.path).then(onClose, () => setAdding(false));
                  }}
                >
                  Add to Inbox
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className={`${ghost} self-start`} data-testid="template-new" onClick={() => setDraft({ path: null, name: '', text: '' })}>
            + New template
          </button>
        </div>
      ) : (
        <>
          <Empty action={{ label: 'Start with a packing list', onClick: () => setDraft(PACKING) }}>Lists you use again and again, like packing for a trip. Keep one here and add it to your Inbox whenever you need it.</Empty>
          <button type="button" className={ghost} data-testid="template-new" onClick={() => setDraft({ path: null, name: '', text: '' })}>
            + New template
          </button>
        </>
      )}
    </Sheet>
  );
}

function Editor({ draft, onBack, onClose }: { draft: Draft; onBack: () => void; onClose: () => void }) {
  const { service } = useApp().rt;
  const [name, setName] = useState(draft.name);
  const [text, setText] = useState(draft.text);
  const [error, setError] = useState('');
  const items = itemsFromText(text);
  const changed = name !== draft.name || text !== draft.text;
  const leave = (go: () => void) => () => (!changed || confirm('Leave without saving your changes?')) && go();
  return (
    <Sheet title={draft.path ? 'Edit template' : 'New template'} onClose={leave(onClose)} onBack={leave(onBack)} testId="template-editor">
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim() || !items.length) return;
          if (await service.saveTaskTemplate(name, items, draft.path)) onBack();
          else setError('You already have a template with that name. Pick another.');
        }}
      >
        <label className={note}>
          Name
          <input className={`${input} mt-1`} value={name} placeholder="Packing list" maxLength={60} onChange={(e) => (setName(e.target.value), setError(''))} autoFocus={!draft.name} />
        </label>
        {error && (
          <p role="alert" className="text-[14px] text-pen-red">
            {error}
          </p>
        )}
        <label className={note}>
          Items, one per line
          <textarea className={`${input} mt-1 min-h-72 py-2 leading-relaxed`} value={text} placeholder={'Passport\nPhone charger\nToothbrush'} onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="flex items-center gap-2">
          <button type="submit" className={btn} disabled={!name.trim() || !items.length}>
            Save
          </button>
          <span className="flex-1 text-[13px] text-pencil">{count(items.length)}</span>
          {draft.path && (
            <button type="button" className={`${ghost} text-pen-red`} onClick={() => void service.removeTaskTemplate(draft.path!).then(onClose) /* back to the Inbox, where Undo can be seen */}>
              Delete
            </button>
          )}
        </div>
      </form>
    </Sheet>
  );
}
