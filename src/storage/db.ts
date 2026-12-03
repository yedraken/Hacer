import { isSandbox } from '../app/sandbox';
import { createLocalDb } from './repo.dexie';

/** Sandbox mode opens a separate database that never syncs (spec §8). */
export const sandbox = isSandbox();
export const localDb = createLocalDb(sandbox ? 'smart-triage-sandbox' : 'smart-triage-files');
