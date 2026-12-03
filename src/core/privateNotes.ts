// S32 Private scratchpad: zero-knowledge notes in /Private_Notes/.
//
// Each note is encrypted on the device before it is written, so the local database and the cloud
// drive only ever hold ciphertext. A vault keypair (ECDH P-256) makes quick capture possible while
// locked: a new note is sealed to the vault's public key with a one-off key, and only the private
// key (itself encrypted with a key derived from the master password) can open it.
//
//   _vault.json  { salt, iterations, pub, priv: AES-GCM(PBKDF2(password), pkcs8) }
//   <id>.md.enc  "HACER-NOTE v1\n" + base64(JSON { epk, iv, ct })
//
// Per note: shared = ECDH(ephemeral, vault pub) → HKDF-SHA256(salt = epk, info) → AES-256-GCM.

export const PRIVATE_NOTES = 'Private_Notes';
export const VAULT_PATH = `/${PRIVATE_NOTES}/_vault.json`;
export const NOTE_PREFIX = 'HACER-NOTE v1\n';
const ITERATIONS = 600_000;
const INFO = new TextEncoder().encode('hacer private note v1');

export interface NotesVault {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  pub: string;
  priv: string;
}

export interface PrivateNote {
  path: string;
  body: string;
  created: number;
  updated: number;
}

export class WrongPasswordError extends Error {}

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function unb64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const isPrivateNotePath = (p: string) => p.toLowerCase().startsWith(`/${PRIVATE_NOTES.toLowerCase()}/`) && p.toLowerCase().endsWith('.md.enc');
export const isPrivateArea = (p: string) => p.toLowerCase().startsWith(`/${PRIVATE_NOTES.toLowerCase()}/`);

async function passwordKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function seal(key: CryptoKey, data: Uint8Array): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data as BufferSource));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64(out);
}

async function open(key: CryptoKey, text: string): Promise<Uint8Array> {
  const raw = unb64(text);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12)));
}

const importPub = (raw: string) => crypto.subtle.importKey('raw', unb64(raw), { name: 'ECDH', namedCurve: 'P-256' }, true, []);

/** The private key in a form the OS keystore can hold (for fingerprint / Windows Hello unlock). */
export async function exportPrivate(key: CryptoKey): Promise<string> {
  return b64(new Uint8Array(await crypto.subtle.exportKey('pkcs8', key)));
}
export async function importPrivate(pkcs8: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('pkcs8', unb64(pkcs8), { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
}

export function passwordProblem(p: string): string | null {
  if (p.length < 8) return 'Use at least 8 characters. A short phrase works well.';
  if (/^(.)\1+$/.test(p)) return 'Too repetitive.';
  return null;
}

export async function createVault(password: string, iterations = ITERATIONS): Promise<{ vault: NotesVault; key: CryptoKey }> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const wrap = await passwordKey(password, salt, iterations);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { key: pair.privateKey, vault: { v: 1, kdf: 'PBKDF2-SHA256', iterations, salt: b64(salt), pub: b64(pub), priv: await seal(wrap, pkcs8) } };
}

export async function unlockVault(vault: NotesVault, password: string): Promise<CryptoKey> {
  const wrap = await passwordKey(password, unb64(vault.salt), vault.iterations);
  let pkcs8: Uint8Array;
  try {
    pkcs8 = await open(wrap, vault.priv);
  } catch {
    throw new WrongPasswordError('Wrong password');
  }
  return crypto.subtle.importKey('pkcs8', pkcs8 as BufferSource, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
}

/** New password, same keypair: existing notes stay readable without re-encrypting them. */
export async function rewrapVault(vault: NotesVault, key: CryptoKey, password: string): Promise<NotesVault> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const wrap = await passwordKey(password, salt, vault.iterations);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', key));
  return { ...vault, salt: b64(salt), priv: await seal(wrap, pkcs8) };
}

async function noteKey(priv: CryptoKey, pub: CryptoKey, epk: Uint8Array): Promise<CryptoKey> {
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: epk as BufferSource, info: INFO }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Encrypt a note to the vault. Needs only the public half, so it works while locked. */
export async function sealNote(vault: NotesVault, note: { body: string; created: number; updated: number }): Promise<string> {
  const eph = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const epk = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const key = await noteKey(eph.privateKey, await importPub(vault.pub), epk);
  const ct = await seal(key, enc.encode(JSON.stringify({ body: note.body, created: note.created, updated: note.updated })));
  const json = JSON.stringify({ epk: b64(epk), ct });
  return NOTE_PREFIX + b64(enc.encode(json)).replace(/(.{76})/g, '$1\n') + '\n';
}

export async function openNote(priv: CryptoKey, path: string, text: string): Promise<PrivateNote> {
  if (!text.startsWith(NOTE_PREFIX)) throw new Error('Not a private note');
  const { epk, ct } = JSON.parse(dec.decode(unb64(text.slice(NOTE_PREFIX.length)))) as { epk: string; ct: string };
  const e = unb64(epk);
  const key = await noteKey(priv, await importPub(epk), e);
  const o = JSON.parse(dec.decode(await open(key, ct))) as { body: string; created: number; updated: number };
  return { path, body: String(o.body ?? ''), created: Number(o.created) || 0, updated: Number(o.updated) || 0 };
}

/** First line, without Markdown marks, as a list title. */
export function privateNoteTitle(body: string): string {
  const line = body.split('\n').find((l) => l.trim()) ?? '';
  return line.replace(/^#+\s*|[*_`>]/g, '').trim().slice(0, 80) || 'Untitled';
}

export function parseVault(text: string | null | undefined): NotesVault | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as NotesVault;
    return v?.v === 1 && v.pub && v.priv && v.salt ? v : null;
  } catch {
    return null;
  }
}

export const newNotePath = (id: string) => `/${PRIVATE_NOTES}/${id}.md.enc`;
