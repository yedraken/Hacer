import { copyLegacyDb, createLocalDb } from './repo.dexie';

/** One local database per device. "smart-triage-files" (the Triage name) is copied over once (§9.1). */
export const localDb = createLocalDb('hacer-files');
export const migrateLegacyDb = () => copyLegacyDb('smart-triage-files', localDb);
