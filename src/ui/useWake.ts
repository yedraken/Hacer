// Starts/stops the catchphrase listener to match Settings.
import { useEffect, useState } from 'react';
import { startWakeListener, type WakeController } from '../adapters/wake';
import { showSnackbar } from '../app/events';
import type { Runtime } from '../app/runtime';
import { cleanPhrase, phraseProblem, type WakeSettings } from '../app/settings';
import { normalizeSpoken } from '../core';
import { assistant, shouldSortVoice } from '../app/assistant';

export function useWake(rt: Runtime | null, wake: WakeSettings) {
  const [hearing, setHearing] = useState(false);

  useEffect(() => {
    if (!rt) return;
    const add = (text: string) => {
      if (text.trim() && shouldSortVoice(rt.service, text)) return void assistant.addVoice(text);
      const t = normalizeSpoken(text);
      if (t) void rt.service.capture(t, 'voice');
    };
    if (!wake.enabled || phraseProblem(wake.phrase)) return;
    let ctl: WakeController | null = null;
    let cancelled = false;
    void startWakeListener(cleanPhrase(wake.phrase), wake.background, {
      onCapture: add,
      onListening: setHearing,
      onError: (m) => showSnackbar({ key: 'wake', message: m }),
    }).then((c) => (cancelled ? void c.stop() : (ctl = c)));
    return () => {
      cancelled = true;
      setHearing(false);
      void ctl?.stop();
    };
  }, [rt, wake.enabled, wake.phrase, wake.background]);

  return hearing;
}
