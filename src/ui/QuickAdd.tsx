// Windows quick-add popup (spec §5). Saves a capture; the main window triages and files it.
import { useEffect, useRef, useState } from 'react';
import { useRuntime, useSettings, useTheme } from './hooks';

async function hide() {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().hide();
}

export function QuickAdd() {
  const rt = useRuntime(true);
  const s = useSettings();
  useTheme(s.theme);
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onFocus = () => {
      setText('');
      input.current?.focus();
    };
    const onBlur = () => void hide();
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  return (
    <form
      className="paper flex h-dvh items-center border-2 border-ink px-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const value = text;
        setText('');
        await hide();
        if (rt && value.trim()) await rt.service.capture(value, 'hotkey', { snackbar: false });
      }}
    >
      <input
        ref={input}
        autoFocus
        aria-label="Quick add task"
        className="w-full bg-transparent text-[18px] text-ink placeholder:text-pencil focus:outline-none"
        placeholder="Create a budget due tomorrow #finance"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && void hide()}
      />
    </form>
  );
}
