import { describe, expect, it } from 'vitest';
import { WrongPassphraseError, decryptText, encryptText, isEncrypted, newConfig, unlockConfig } from '../src/sync/crypto';

describe('sync encryption', () => {
  it('round-trips, hides content, uses random IVs, rejects wrong passphrases and tampering', async () => {
    const { config, key } = await newConfig('correct horse battery staple');
    const md = '---\nid: abc\ntitle: "Secret plan ✓"\n---\n- [ ] step';
    const ct = await encryptText(key, md);
    expect(isEncrypted(ct)).toBe(true);
    expect(ct).not.toContain('Secret');
    expect(await decryptText(key, ct)).toBe(md);
    expect(ct === (await encryptText(key, md))).toBe(false);
    const k2 = await unlockConfig(JSON.parse(JSON.stringify(config)), 'correct horse battery staple');
    expect(await decryptText(k2, ct)).toBe(md);
    let wrong = false;
    try { await unlockConfig(config, 'wrong passphrase!!'); } catch (e) { wrong = e instanceof WrongPassphraseError; }
    expect(wrong).toBe(true);
    const tampered = ct.slice(0, -10) + (ct.slice(-10, -9) === 'A' ? 'B' : 'A') + ct.slice(-9);
    let t = false;
    try { await decryptText(key, tampered); } catch { t = true; }
    expect(t).toBe(true);
    expect(JSON.stringify(config)).not.toContain('horse');
  });
});
