import { Injectable } from '@nestjs/common';
import { createPublicKey, createVerify, type KeyObject } from 'node:crypto';
import { addDays, today } from '../common/dates';
import { ROLES } from '../common/enums';
import { DEFAULT_MATRIX, PERMISSION_IDS } from '../common/permissions';
import { config } from '../config';
import { PrismaService } from './prisma.service';

export type BlueStarClaims = {
  sub: string;
  prov: string | null;
  email: string | null;
  adm: string[];
};

export type BlueStarProfile = {
  name?: string | null;
  email?: string | null;
};

export type FetchJson = (url: string) => Promise<unknown>;

/**
 * Verify a BlueStar access token against the RS256 keys published by the
 * authentication service. Keys are cached for ten minutes; an unknown kid
 * can trigger another fetch at most once every thirty seconds.
 */
export function jwksVerifier(opts: {
  url: string;
  issuer: string;
  audience: string | string[];
  fetchJson?: FetchJson;
  now?: () => number;
}) {
  const { url, issuer, audience, fetchJson = defaultFetchJson, now = () => Date.now() } = opts;
  let keys = new Map<string, KeyObject>();
  let fetchedAt: number | null = null;
  let lastTry: number | null = null;

  const refresh = async () => {
    lastTry = now();
    const jwks = await fetchJson(url);
    const next = new Map<string, KeyObject>();
    const list = Array.isArray((jwks as { keys?: unknown })?.keys) ? (jwks as { keys: unknown[] }).keys : [];
    for (const k of list) {
      if (k && typeof k === 'object' && 'kid' in k && 'kty' in k) {
        const jwk = k as { kid?: unknown; kty?: unknown };
        if (typeof jwk.kid === 'string' && jwk.kty === 'RSA') {
          try {
            next.set(jwk.kid, createPublicKey({ key: k as any, format: 'jwk' }));
          } catch {
            // Ignore malformed keys and keep the other usable keys.
          }
        }
      }
    }
    keys = next;
    fetchedAt = now();
  };

  const keyFor = async (kid: string) => {
    if (fetchedAt === null || now() - fetchedAt > 600_000) await refresh().catch(() => undefined);
    if (!keys.has(kid) && (lastTry === null || now() - lastTry > 30_000)) await refresh().catch(() => undefined);
    return keys.get(kid) ?? null;
  };

  return async (token: unknown): Promise<BlueStarClaims | null> => {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [h, p, s] = parts;
    if (!h || !p || !s) return null;

    let head: any;
    let body: any;
    try {
      head = JSON.parse(Buffer.from(h, 'base64url').toString());
      body = JSON.parse(Buffer.from(p, 'base64url').toString());
    } catch {
      return null;
    }
    if (!head || typeof head !== 'object' || !body || typeof body !== 'object') return null;
    if (head.alg !== 'RS256' || typeof head.kid !== 'string' || !head.kid) return null;

    const key = await keyFor(head.kid);
    if (!key) return null;
    let verified = false;
    try {
      verified = createVerify('RSA-SHA256').update(`${h}.${p}`).verify(key, Buffer.from(s, 'base64url'));
    } catch {
      return null;
    }
    if (!verified) return null;

    const aud = Array.isArray(body.aud) ? body.aud : [body.aud];
    const want = Array.isArray(audience) ? audience : [audience];
    if (
      body.iss !== issuer ||
      !aud.some((a: unknown) => want.includes(String(a))) ||
      body.typ !== 'access' ||
      !body.exp ||
      body.exp * 1000 <= now() ||
      typeof body.sub !== 'string' ||
      !body.sub
    ) {
      return null;
    }

    return {
      sub: body.sub,
      prov: typeof body.prov === 'string' ? body.prov : null,
      email: typeof body.email === 'string' ? body.email : null,
      adm: Array.isArray(body.adm) ? body.adm.map(String) : [],
    };
  };
}

async function defaultFetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`jwks ${response.status}`);
  return response.json();
}

@Injectable()
export class BlueStarService {
  private cachedVerifier: { key: string; verify: ReturnType<typeof jwksVerifier> } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  returnUrl() {
    return config.publicUrl.replace(/\/+$/, '') + '/auth/callback';
  }

  async exchange(code: string, verifier: string): Promise<{ accessToken: string; profile?: BlueStarProfile } | null> {
    try {
      const response = await fetch(`${config.authOrigin.replace(/\/+$/, '')}/api/auth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          client: config.authClientId,
          return: this.returnUrl(),
        }),
      });
      const session: any = await response.json().catch(() => null);
      if (!response.ok || !session?.accessToken || typeof session.accessToken !== 'string') return null;
      return {
        accessToken: session.accessToken,
        ...(session.profile && typeof session.profile === 'object' ? { profile: session.profile } : {}),
      };
    } catch {
      return null;
    }
  }

  verifyToken(token: unknown): Promise<BlueStarClaims | null> {
    const key = `${config.authJwksUrl}|${config.authOrigin}|${config.authClientId}`;
    if (this.cachedVerifier?.key !== key) {
      this.cachedVerifier = {
        key,
        verify: jwksVerifier({ url: config.authJwksUrl, issuer: config.authOrigin, audience: config.authClientId }),
      };
    }
    return this.cachedVerifier.verify(token);
  }

  async userFor(sub: string, profile?: BlueStarProfile | null) {
    const existing = await this.prisma.user.findUnique({ where: { bluestarId: sub } });
    if (existing) {
      if (existing.status !== 'active') return null;
      await this.ensureStarterProject(existing);
      return existing;
    }

    const rawName = typeof profile?.name === 'string' ? profile.name : '';
    const name = (rawName.replace(/\s+/g, ' ').trim() || '사용자').slice(0, 40);
    const requestedEmail = typeof profile?.email === 'string' ? profile.email.trim() : '';
    let email = `bs-${sub}@users.bluestar.games`;
    if (requestedEmail) {
      const emailOwner = await this.prisma.user.findUnique({ where: { email: requestedEmail } });
      if (!emailOwner) email = requestedEmail;
    }

    const workspace = await this.prisma.workspace.create({ data: { name: `${name}의 워크스페이스` } });
    const user = await this.prisma.user.create({
      data: {
        workspaceId: workspace.id,
        bluestarId: sub,
        name,
        email,
        color: '#4F46E5',
        workspaceRole: 'admin',
        status: 'active',
      },
    });
    await this.ensureStarterProject(user);
    return user;
  }

  /** A person with no project sees an empty app, so the first sign-in gets one project they own. */
  async ensureStarterProject(user: { id: string; workspaceId: string }) {
    if (await this.prisma.projectMember.count({ where: { userId: user.id } })) return;
    const name = '내 프로젝트';
    const start = today();
    await this.prisma.project.create({
      data: {
        workspaceId: user.workspaceId,
        name,
        mark: '내',
        description: '',
        color: '#4F46E5',
        startDate: start,
        endDate: addDays(start, 90),
        searchText: name,
        createdById: user.id,
        permissionsUpdatedById: user.id,
        members: { create: [{ userId: user.id, role: 'admin', lastOpenedAt: new Date() }] },
        rolePermissions: {
          create: PERMISSION_IDS.flatMap((p) => ROLES.map((role) => ({ role, permission: p, allowed: DEFAULT_MATRIX[p][role] }))),
        },
      },
    });
  }
}
