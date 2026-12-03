/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DROPBOX_APP_KEY?: string;
  readonly VITE_WEB_ORIGIN?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
