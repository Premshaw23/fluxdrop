import { describe, it, expect } from 'vitest';
import { demoECDH } from '../lib/crypto/ecdh-demo';
import { demoAESGCM } from '../lib/crypto/aes-demo';

// These tests require a browser-like crypto API (jsdom)
describe('Crypto Demos', () => {
  it('ECDH shared secrets should be equivalent', async () => {
    const { aliceSecret, bobSecret } = await demoECDH();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode('FluxDrop shared secret');
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      aliceSecret,
      plaintext
    );
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      bobSecret,
      ciphertext
    );

    expect(new TextDecoder().decode(decrypted)).toBe('FluxDrop shared secret');
  });

  it('AES-GCM encrypt/decrypt roundtrip', async () => {
    const { decoded } = await demoAESGCM();
    expect(decoded).toBe('Hello, FluxDrop!');
  });
});
