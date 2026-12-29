// Only edits start a save. Closing, hiding or following a link flushes the last draft.
export function noteAutosave(write: (text: string) => Promise<void>, report: () => void) {
  let draft: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain = Promise.resolve();
  const flush = () => {
    clearTimeout(timer);
    chain = chain.then(async () => {
      const text = draft;
      if (text === undefined) return;
      await write(text);
      if (draft === text) draft = undefined;
    }).catch(() => report());
    return chain.then(() => draft === undefined);
  };
  return {
    edit(text: string) {
      draft = text;
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), 600);
    },
    flush,
    pending: () => draft !== undefined,
  };
}
