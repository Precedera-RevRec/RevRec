// ext_agent_host_id: a stable, opaque identifier for this install, chosen before the first
// sign-in and reused across restarts, sign-outs and account switches. OpenAI's overview page
// (read December 1, 2026) recommends urn:ietf:params:oauth:jwk-thumbprint derived from the host's
// public key (RFC 9278); it also accepts urn:uuid and did:key. It is an identifier, not a credential:
// OpenAI does not verify the key, so the private key is not kept.

import { createHash, generateKeyPairSync } from 'node:crypto';

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** RFC 7638 thumbprint of an Ed25519 public JWK, as an RFC 9278 URN. */
export function jwkThumbprintUrn(jwk: { kty: string; crv: string; x: string }): string {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x });
  return `urn:ietf:params:oauth:jwk-thumbprint:sha-256:${b64url(createHash('sha256').update(canonical).digest())}`;
}

export function generateHostId(): string {
  const { publicKey } = generateKeyPairSync('ed25519');
  const jwk = publicKey.export({ format: 'jwk' }) as { kty: string; crv: string; x: string };
  return jwkThumbprintUrn(jwk);
}

export function isValidHostId(v: unknown): v is string {
  return typeof v === 'string' && /^urn:ietf:params:oauth:jwk-thumbprint:sha-256:[A-Za-z0-9_-]{43}$/.test(v);
}
