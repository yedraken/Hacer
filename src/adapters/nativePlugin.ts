// JS side of the app's own Android plugin (native/android/java/TriageNativePlugin.java).
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface QueuedCapture {
  text: string;
  source: 'voice' | 'typed';
}

export interface TriageNativePlugin {
  /** Catchphrase foreground service (on-device Vosk). */
  startWake(o: { phrase: string }): Promise<void>;
  stopWake(): Promise<void>;
  /** Persistent quick-capture notification with an inline text field (spec §9). */
  setQuickCapture(o: { enabled: boolean }): Promise<void>;
  /** Text captured natively (catchphrase, notification) since the last drain. */
  drain(): Promise<{ items: QueuedCapture[] }>;
  /** Opens the phone's calendar app with a new event filled in (Samsung Calendar, Google Calendar…). */
  addToCalendar(o: { title: string; description: string; begin: number; end: number; allDay: boolean }): Promise<void>;
  /** Shares a file (e.g. the .ics export) through Android's share sheet. */
  shareFile(o: { name: string; mime: string; content: string }): Promise<void>;
  /** Google sign-in for Drive sync via Play services; returns a short-lived access token. */
  googleAuthorize(o: { scope: string }): Promise<{ accessToken: string }>;
  /** Snapshot the home-screen widget reads (spec §9). */
  updateWidget(o: { json: string }): Promise<void>;
  addListener(event: 'capture', cb: () => void): Promise<PluginListenerHandle>;
}

export const TriageNative = registerPlugin<TriageNativePlugin>('TriageNative');
