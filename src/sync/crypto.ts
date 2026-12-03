// End-to-end encryption for synced files (Web Crypto: PBKDF2-SHA256 → AES-256-GCM).
// The passphrase and derived key never leave the device; the cloud only ever sees ciphertext
// and a small public config (salt, iteration count, and an encrypted check value).

export const ENC_PREFIX = 'TRIAGE-ENC v1\n';
export const CONFIG_PATH = '/.triage-crypto.json';
const ITERATIONS = 600_000; // OWASP 2023 guidance for PBKDF2-HMAC-SHA256
const CHECK_TEXT = 'triage-passphrase-check';

export interface CryptoConfig {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string; // base64
  check: string; // CHECK_TEXT encrypted with the derived key
}

export class WrongPassphraseError extends Error {}
export class LockedError extends Error {}

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export const isEncrypted = (s: string) => s.startsWith(ENC_PREFIX);

export async function encryptText(key: CryptoKey, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plain)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  // Wrap at 76 chars so the files stay friendly to text tools.
  return ENC_PREFIX + b64(out).replace(/(.{76})/g, '$1\n') + '\n';
}

export async function decryptText(key: CryptoKey, text: string): Promise<string> {
  const raw = unb64(text.slice(ENC_PREFIX.length).replace(/\s+/g, ''));
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) as BufferSource }, key, raw.slice(12) as BufferSource);
    return dec.decode(pt);
  } catch {
    throw new WrongPassphraseError('Could not decrypt');
  }
}

export async function newConfig(passphrase: string): Promise<{ config: CryptoConfig; key: CryptoKey }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  return { key, config: { v: 1, kdf: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: b64(salt), check: await encryptText(key, CHECK_TEXT) } };
}

export async function unlockConfig(config: CryptoConfig, passphrase: string): Promise<CryptoKey> {
  const key = await deriveKey(passphrase, unb64(config.salt), config.iterations);
  if ((await decryptText(key, config.check)) !== CHECK_TEXT) throw new WrongPassphraseError('Wrong passphrase');
  return key;
}

/** Rough strength guide shown while typing (not a security boundary). */
export function passphraseProblem(p: string): string | null {
  if (p.length < 12) return 'Use at least 12 characters (four random words works well).';
  if (/^(.)\1+$/.test(p)) return 'Too repetitive.';
  return null;
}
