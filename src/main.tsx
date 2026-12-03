import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter'; // fonts are bundled, not loaded from a CDN
import '@fontsource-variable/caveat';
import './index.css';
import { completeWebRedirect } from './sync/dropboxAuth';
import { App } from './ui/App';
import { ListeningPill } from './ui/ListeningPill';
import { QuickAdd } from './ui/QuickAdd';
import { OneThingWindow } from './ui/OneThingWindow';
import { NagWindow } from './ui/NagWindow';

async function main() {
  // Finish a Dropbox sign-in redirect before the app boots (web only).
  await completeWebRedirect().catch((e) => console.warn('Dropbox sign-in failed', e));
  // Tauri opens extra windows on these hash routes.
  (window as unknown as { __hacerBoot: number }).__hacerBoot = Date.now();
  const view = location.hash === '#/quickadd' ? <QuickAdd /> : location.hash === '#/listening' ? <ListeningPill /> : location.hash === '#/onething' ? <OneThingWindow /> : location.hash === '#/nag' ? <NagWindow /> : <App />;
  if (location.hash === '#/listening') document.documentElement.style.background = 'transparent';
  createRoot(document.getElementById('root')!).render(<StrictMode>{view}</StrictMode>);
}

void main();
