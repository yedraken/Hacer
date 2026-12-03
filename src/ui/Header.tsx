import type { Theme } from '../app/settings';
import type { SyncStatus } from '../sync/mirror';
import { Cloud, CloudOff, Ear, ICON, Loader2, Lock, Monitor, Moon, Settings, Sun } from './icons';

const NEXT: Record<Theme, Theme> = { auto: 'light', light: 'night', night: 'auto' };
const THEME_LABEL: Record<Theme, string> = { auto: 'Theme: automatic', light: 'Theme: light', night: 'Theme: night' };

export function Header({ sync, theme, onTheme, onSettings, wake }: { sync: SyncStatus; theme: Theme; onTheme: (t: Theme) => void; onSettings: () => void; wake: { on: boolean; phrase: string; hearing: boolean } }) {
  const syncLabel = { off: 'Not syncing', syncing: 'Syncing', idle: 'Synced', offline: 'Offline', error: 'Sync problem', locked: 'Sync paused: enter your passphrase' }[sync];
  return (
    <header className="flex h-16 items-center gap-1">
      <h1 className="mr-auto font-hand text-[34px] font-bold leading-none text-ink">Triage</h1>
      {wake.on && (
        <span data-testid="wake-indicator" className={`mr-1 hidden items-center gap-1 rounded-full px-3 py-1 text-[13px] sm:flex ${wake.hearing ? 'bg-pen-red text-paper' : 'text-pencil'}`} title={`Listening for “${wake.phrase}”`}>
          <Ear {...ICON} size={16} /> “{wake.phrase}”
        </span>
      )}
      {sync !== 'off' && (
        <button type="button" onClick={onSettings} data-testid="sync-status" className={`grid size-12 place-items-center rounded-full ${sync === 'locked' ? 'text-pen-red' : 'text-pencil'}`} title={syncLabel} aria-label={syncLabel}>
          {sync === 'syncing' ? <Loader2 {...ICON} className="animate-spin" /> : sync === 'idle' ? <Cloud {...ICON} /> : sync === 'locked' ? <Lock {...ICON} /> : <CloudOff {...ICON} />}
        </button>
      )}
      <button type="button" data-testid="theme" aria-label={`${THEME_LABEL[theme]}. Change`} title={THEME_LABEL[theme]} onClick={() => onTheme(NEXT[theme])} className="grid size-12 place-items-center rounded-full text-ink hover:bg-paper-2">
        {theme === 'auto' ? <Monitor {...ICON} /> : theme === 'light' ? <Sun {...ICON} /> : <Moon {...ICON} />}
      </button>
      <button type="button" aria-label="Settings" data-testid="settings" onClick={onSettings} className="grid size-12 place-items-center rounded-full text-ink hover:bg-paper-2">
        <Settings {...ICON} />
      </button>
    </header>
  );
}
