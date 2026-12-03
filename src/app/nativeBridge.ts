// Hooks that only exist on native platforms (spec §5).
import { systemNotify } from '../adapters/notify';
import { platform } from '../adapters/platform';
import { webSpeechEngine, type SpeechSession } from '../adapters/speech';
import { normalizeSpoken, topQuickWins, widgetSnapshot } from '../core';
import { localDb } from '../storage/db';
import type { Runtime } from './runtime';
import { settings } from './settings';
import { metasFromFiles, tasksFromFiles } from './taskService';

export type CaptureRequest = { mode: 'share'; text: string } | { mode: 'voice' } | { mode: 'text' };

async function captureAndConfirm(rt: Runtime, text: string, source: 'voice' | 'hotkey' | 'share') {
  const r = await rt.service.capture(source === 'voice' ? normalizeSpoken(text) : text, source, { snackbar: false });
  if (!r) return systemNotify("Didn't catch that");
  const t = await Promise.race([r.done, new Promise<null>((res) => setTimeout(() => res(null), 4000))]);
  await systemNotify(t ? `Task added: ${t.title} (${t.estimated_minutes} min)` : 'Task saved · triaging…', { haptic: true });
}

/** Windows main window: tray, Ctrl+Shift+V hold-to-talk, tray completions, hotkey problems. */
export async function initTauriMain(rt: Runtime): Promise<void> {
  if (platform !== 'tauri') return;
  const [{ listen }, { invoke }] = await Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/core')]);

  // Spec §5: while Ctrl+Shift+V is held, capture with the Web Speech API. If WebView2 can't run
  // it, fall back to the Rust recorder + your speech-to-text provider.
  let web: Promise<SpeechSession | null> | null = null;
  let native = false;
  await listen<{ state: 'pressed' | 'released'; heldMs: number }>('voice-hold', async ({ payload }) => {
    if (payload.state === 'pressed') {
      native = false;
      web = webSpeechEngine.start().catch(async () => {
        native = true;
        await invoke('native_record_start').catch((e) => systemNotify(String(e)));
        return null;
      });
      return;
    }
    const pending = web;
    web = null;
    if (!pending) return;
    const session = await pending;
    if (payload.heldMs < 400) {
      session?.cancel();
      if (native) await invoke('native_record_cancel').catch(() => {});
      return void systemNotify('Hold to talk');
    }
    try {
      let text = '';
      if (session) text = await session.stop();
      else if (native) {
        const wav = await invoke<ArrayBuffer>('native_record_stop');
        const { transcribe } = await import('../ai/llm');
        text = await transcribe(new Blob([wav], { type: 'audio/wav' }), 'voice.wav', settings.get().ai);
      }
      if (!text.trim()) return void systemNotify("Didn't catch that");
      await captureAndConfirm(rt, text, 'voice');
    } catch (e) {
      const { voiceErrorMessage } = await import('../adapters/speech');
      await systemNotify(voiceErrorMessage(e));
    }
  });

  await listen<{ path: string }>('tray-complete', ({ payload }) => void rt.service.setStatus(payload.path, 'done', false));
  await listen('open-settings', () => window.dispatchEvent(new CustomEvent('open-settings')));

  // Tray: top 3 quick wins, rebuilt on every change (spec §5).
  localDb.files.subscribe((files) => {
    const items = topQuickWins(tasksFromFiles(files)).map((t) => ({ path: t.path, title: t.title.slice(0, 60), minutes: t.estimated_minutes }));
    void invoke('set_tray_quick_wins', { items });
  });

  const hk = settings.get().hotkeys;
  await invoke('set_hotkeys', { quickAdd: hk.quickAdd, voice: hk.voice }).catch(() => {});
  const failures = await invoke<[string, string][]>('take_hotkey_failures').catch(() => [] as [string, string][]);
  if (failures.length) {
    await systemNotify(`${failures.map(([, s]) => s).join(' and ')} is taken by another app. Pick another in Settings.`);
    window.dispatchEvent(new CustomEvent('open-settings'));
  }
}

/** Android: share target, tile / launcher deep links, resume sync. */
export async function initAndroid(rt: Runtime, onCapture: (c: CaptureRequest) => void): Promise<void> {
  if (platform !== 'capacitor') return;
  const [{ App }, { SendIntent }] = await Promise.all([import('@capacitor/app'), import('send-intent')]);

  const handleUrl = (url: string | undefined) => {
    if (!url?.startsWith('smarttriage://capture')) return;
    const mode = new URL(url).searchParams.get('mode');
    if (mode === 'voice') onCapture({ mode: 'voice' });
    if (mode === 'text') onCapture({ mode: 'text' }); // widget "+" → quick-add modal
  };
  handleUrl((await App.getLaunchUrl())?.url);
  await App.addListener('appUrlOpen', ({ url }) => handleUrl(url));

  const checkShare = async () => {
    try {
      const r = await SendIntent.checkSendIntentReceived();
      const text = [r.description, r.title, r.url].find((s) => s && s.trim());
      if (text) onCapture({ mode: 'share', text: decodeURIComponent(text) });
    } catch {
      /* no share */
    }
  };
  await checkShare();
  window.addEventListener('sendIntentReceived', () => void checkShare());
  // Sweep text captured natively (catchphrase service, quick-capture notification) into triage.
  const { TriageNative } = await import('../adapters/nativePlugin');
  const sweep = async () => {
    const { items } = await TriageNative.drain().catch(() => ({ items: [] }));
    for (const it of items) {
      const text = it.source === 'voice' ? normalizeSpoken(it.text) : it.text;
      if (text.trim()) await rt.service.capture(text, it.source === 'voice' ? 'voice' : 'typed');
    }
  };
  await sweep();
  await TriageNative.addListener('capture', () => void sweep());

  // Keep the home-screen widget's snapshot fresh (spec §9: no cloud polling from the widget).
  let timer: ReturnType<typeof setTimeout> | null = null;
  localDb.files.subscribe((files) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const snap = widgetSnapshot(tasksFromFiles(files), metasFromFiles(files), settings.get().focusLimit);
      void TriageNative.updateWidget({ json: JSON.stringify(snap) }).catch(() => {});
    }, 500);
  });

  // Persistent quick-capture notification follows the setting.
  const applyQuickCapture = () => void TriageNative.setQuickCapture({ enabled: settings.get().quickCaptureNotification }).catch(() => {});
  applyQuickCapture();
  settings.subscribe(applyQuickCapture);

  await App.addListener('resume', () => {
    void sweep();
    void rt.mirror.sync();
  });
  await App.addListener('pause', () => void rt.mirror.sync());
}

export async function finishAndroidCapture(): Promise<void> {
  if (platform !== 'capacitor') return;
  const { SendIntent } = await import('send-intent');
  SendIntent.finish();
}

export { captureAndConfirm };
