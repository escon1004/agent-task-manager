import test from 'node:test';
import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';

import { config } from '../src/config';
import { BlueStarService, jwksVerifier } from '../src/services/bluestar.service';

const KID = 'test-key';
const ISSUER = 'https://auth.bluestar.games';
const AUDIENCE = 'agent-task';
const NOW = 1_700_000_000_000;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherPrivateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const jwk: any = publicKey.export({ format: 'jwk' });
jwk.kid = KID;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const claims = (overrides: Record<string, unknown> = {}) => ({
  sub: 'blue-star-user',
  prov: 'google',
  email: 'user@example.com',
  adm: ['admin'],
  iss: ISSUER,
  aud: [AUDIENCE, 'another-client'],
  typ: 'access',
  exp: NOW / 1000 + 60,
  ...overrides,
});

function token(payload: Record<string, unknown>, headerOverrides: Record<string, unknown> = {}, signingKey: KeyObject = privateKey) {
  const header = { alg: 'RS256', kid: KID, ...headerOverrides };
  const h = encode(header);
  const p = encode(payload);
  if (header.alg === 'none') return `${h}.${p}.`;
  const signature = createSign('RSA-SHA256').update(`${h}.${p}`).sign(signingKey).toString('base64url');
  return `${h}.${p}.${signature}`;
}

function verifier() {
  return jwksVerifier({
    url: 'https://auth.bluestar.games/.well-known/jwks.json',
    issuer: ISSUER,
    audience: AUDIENCE,
    fetchJson: async () => ({ keys: [jwk] }),
    now: () => NOW,
  });
}

test('valid RS256 access token returns BlueStar claims', async () => {
  const result = await verifier()(token(claims()));
  assert.deepEqual(result, {
    sub: 'blue-star-user',
    prov: 'google',
    email: 'user@example.com',
    adm: ['admin'],
  });
});

test('wrong signature returns null', async () => {
  assert.equal(await verifier()(token(claims(), {}, otherPrivateKey)), null);
});

test('different audience returns null', async () => {
  assert.equal(await verifier()(token(claims({ aud: 'somebody-else' }))), null);
});

test('different issuer returns null', async () => {
  assert.equal(await verifier()(token(claims({ iss: 'https://evil.example' }))), null);
});

test('non-access token type returns null', async () => {
  assert.equal(await verifier()(token(claims({ typ: 'id' }))), null);
});

test('expired token returns null', async () => {
  assert.equal(await verifier()(token(claims({ exp: NOW / 1000 - 1 }))), null);
});

test('unknown kid returns null', async () => {
  assert.equal(await verifier()(token(claims(), { kid: 'unknown-key' })), null);
});

test('alg none returns null', async () => {
  assert.equal(await verifier()(token(claims(), { alg: 'none' })), null);
});

test('returnUrl removes trailing slashes', () => {
  const service = new BlueStarService({} as any);
  const original = config.publicUrl;
  config.publicUrl = 'http://localhost:5173///';
  try {
    assert.equal(service.returnUrl(), 'http://localhost:5173/auth/callback');
  } finally {
    config.publicUrl = original;
  }
});
