import { describe, expect, it } from 'vitest';
import {
  createEnterpriseOidcRequest,
  enterpriseSsoRequired,
  resolveEnterpriseIdentityBinding,
  validateEnterpriseOidcCallbackState,
  validateEnterpriseOidcClaims,
  validateEnterpriseOidcConfig,
  validateEnterpriseOidcDiscovery,
} from '../apps/web/src/lib/server/enterprise-oidc.js';

const config = validateEnterpriseOidcConfig({
  issuer: 'https://id.example.test',
  clientId: 'client-test',
  redirectUri: 'https://myowl.example.test/api/auth/enterprise/callback',
  verifiedDomains: ['example.test'],
});

describe('enterprise OIDC contract', () => {
  it('rejects enabled configuration and cross-origin discovery endpoints', () => {
    expect(() => validateEnterpriseOidcConfig({ ...config, enabled: true })).toThrow('ENTERPRISE_OIDC_REQUIRES_PROVIDER_ACCEPTANCE');
    expect(() => validateEnterpriseOidcDiscovery({
      issuer: config.issuer,
      authorizationEndpoint: 'https://evil.example.test/authorize',
      tokenEndpoint: 'https://id.example.test/token',
      jwksUri: 'https://id.example.test/jwks',
    }, config.issuer)).toThrow('ENTERPRISE_OIDC_ENDPOINT_ORIGIN_MISMATCH');
  });

  it('creates PKCE material and requires matching state and nonce', () => {
    const request = createEnterpriseOidcRequest();
    expect(request.codeChallenge).not.toBe(request.codeVerifier);
    expect(() => validateEnterpriseOidcCallbackState({ state: request.state, cookieState: request.state, expectedNonce: request.nonce, nonce: request.nonce })).not.toThrow();
    expect(() => validateEnterpriseOidcCallbackState({ ...request, cookieState: 'wrong', expectedNonce: request.nonce, nonce: request.nonce })).toThrow('ENTERPRISE_OIDC_STATE_INVALID');
  });

  it('validates issuer, verified email, nonce, time and organization domain', () => {
    const request = createEnterpriseOidcRequest();
    const now = 1_800_000_000;
    expect(validateEnterpriseOidcClaims({ issuer: config.issuer, audience: 'client-test', subject: 'sub-1', email: 'User@Example.Test', emailVerified: true, nonce: request.nonce, expiresAt: now + 60, issuedAt: now }, config, request.nonce, now)).toMatchObject({ email: 'user@example.test', domain: 'example.test' });
    expect(() => validateEnterpriseOidcClaims({ issuer: config.issuer, audience: 'client-test', subject: 'sub-1', email: 'user@other.test', emailVerified: true, nonce: request.nonce, expiresAt: now + 60, issuedAt: now }, config, request.nonce, now)).toThrow('ENTERPRISE_OIDC_CLAIMS_INVALID');
  });

  it('never silently links a provider identity to another account', () => {
    const identity = { issuer: config.issuer, subject: 'sub-1', email: 'user@example.test', domain: 'example.test' };
    expect(resolveEnterpriseIdentityBinding({ identity, existingUserId: 'usr-1', authenticatedUserId: 'usr-1' })).toMatchObject({ kind: 'existing_identity', userId: 'usr-1' });
    expect(() => resolveEnterpriseIdentityBinding({ identity, existingUserId: 'usr-1' })).toThrow('ENTERPRISE_OIDC_EXPLICIT_LINK_REQUIRED');
    expect(resolveEnterpriseIdentityBinding({ identity, authenticatedUserId: 'usr-2' })).toMatchObject({ kind: 'explicit_link_required' });
  });

  it('only enforces SSO for verified organization domains', () => {
    expect(enterpriseSsoRequired('person@example.test', ['example.test'])).toBe(true);
    expect(enterpriseSsoRequired('person@example.test.evil', ['example.test'])).toBe(false);
  });
});
