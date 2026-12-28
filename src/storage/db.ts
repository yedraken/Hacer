import { copyLegacyDb, createLocalDb, deleteDb } from './repo.dexie';

const LEGACY = 'smart-triage-files';

/** One local database per device. "smart-triage-files" (the Triage name) is copied over once (§9.1). */
export const localDb = createLocalDb('hacer-files');
export const migrateLegacyDb = () => copyLegacyDb(LEGACY, localDb);

/**
 * Clear this device: the old database too, or its tasks would be copied over again on the next start. It goes
 * first, while the current one still says it was copied, in case we're cut off in between.
 */
export async function eraseLocalDbs(): Promise<void> {
  await deleteDb(LEGACY);
  await localDb.destroy();
}
