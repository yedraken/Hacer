import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.smarttriage',
  appName: 'Smart Triage',
  webDir: 'dist',
  android: { allowMixedContent: false },
};

export default config;
