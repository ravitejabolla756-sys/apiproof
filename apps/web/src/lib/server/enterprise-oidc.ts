import crypto from 'node:crypto';

export interface EnterpriseOidcDiscovery {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
}

export interface EnterpriseOidcConfig {
  issuer: string;
  clientId: string;
  redirectUri: string;
  verifiedDomains: readonly string[];
  enabled: false;
}

export interface EnterpriseOidcRequest {
  state: string;
  nonce: string;
  codeVerifier: string;
  codeChallenge: string;
}

export interface EnterpriseOidcClaims {
  issuer: string;
  audience: string | readonly string[];
  subject: string;
  email: string;
  emailVerified: boolean;
  nonce: string;
  expiresAt: number;
  issuedAt: number;
}

export interface EnterpriseIdentity {
  issuer: string;
  subject: string;
  email: string;
  domain: string;
}

export type EnterpriseIdentityBinding =
  | { kind: 'new_identity'; identity: EnterpriseIdentity }
  | { kind: 'existing_identity'; identity: EnterpriseIdentity; userId: string }
  | { kind: 'explicit_link_required'; identity: EnterpriseIdentity };

function validHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.hash;
  } catch {
    return false;
  }
}

function normalizeDomain(value: string): string | null {
  const domain = value.trim().toLowerCase().replace(/^\.+/, '');
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain) ? domain : null;
}

function timingSafeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

export function validateEnterpriseOidcDiscovery(discovery: EnterpriseOidcDiscovery, expectedIssuer: string): void {
  if (!validHttpsUrl(expectedIssuer) || discovery.issuer !== expectedIssuer) throw new Error('ENTERPRISE_OIDC_ISSUER_INVALID');
  for (const endpoint of [discovery.authorizationEndpoint, discovery.tokenEndpoint, discovery.jwksUri]) {
    if (!validHttpsUrl(endpoint)) throw new Error('ENTERPRISE_OIDC_ENDPOINT_INVALID');
  }
  const issuerOrigin = new URL(expectedIssuer).origin;
  for (const endpoint of [discovery.authorizationEndpoint, discovery.tokenEndpoint, discovery.jwksUri]) {
    if (new URL(endpoint).origin !== issuerOrigin) throw new Error('ENTERPRISE_OIDC_ENDPOINT_ORIGIN_MISMATCH');
  }
}

export function validateEnterpriseOidcConfig(input: Omit<EnterpriseOidcConfig, 'enabled'> & { enabled?: boolean }): EnterpriseOidcConfig {
  if (!validHttpsUrl(input.issuer) || !input.clientId.trim() || input.clientId.length > 512 || !validHttpsUrl(input.redirectUri)) {
    throw new Error('ENTERPRISE_OIDC_CONFIG_INVALID');
  }
  const domains = input.verifiedDomains.map(normalizeDomain);
  if (domains.length === 0 || domains.some((domain) => !domain)) throw new Error('ENTERPRISE_OIDC_DOMAIN_INVALID');
  if (input.enabled === true) throw new Error('ENTERPRISE_OIDC_REQUIRES_PROVIDER_ACCEPTANCE');
  return { issuer: input.issuer, clientId: input.clientId.trim(), redirectUri: input.redirectUri, verifiedDomains: domains as string[], enabled: false };
}

export function createEnterpriseOidcRequest(): EnterpriseOidcRequest {
  const state = crypto.randomBytes(32).toString('base64url');
  const nonce = crypto.randomBytes(32).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { state, nonce, codeVerifier, codeChallenge };
}

export function validateEnterpriseOidcCallbackState(input: {
  state: string;
  cookieState: string;
  expectedNonce: string;
  nonce: string;
}): void {
  if (!input.state || !input.cookieState || !input.expectedNonce || !input.nonce
    || !timingSafeEqual(input.state, input.cookieState) || !timingSafeEqual(input.expectedNonce, input.nonce)) {
    throw new Error('ENTERPRISE_OIDC_STATE_INVALID');
  }
}

export function validateEnterpriseOidcClaims(
  claims: EnterpriseOidcClaims,
  config: Pick<EnterpriseOidcConfig, 'issuer' | 'verifiedDomains'>,
  expectedNonce: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): EnterpriseIdentity {
  const audience = Array.isArray(claims.audience) ? claims.audience : [claims.audience];
  const email = claims.email.trim().toLowerCase();
  const domain = email.split('@')[1] ?? '';
  const normalizedDomains = config.verifiedDomains.map(normalizeDomain).filter((value): value is string => value !== null);
  if (claims.issuer !== config.issuer || !audience.length || !claims.subject || claims.subject.length > 255
    || !/^\S+@\S+$/.test(email) || claims.emailVerified !== true || !timingSafeEqual(claims.nonce, expectedNonce)
    || !Number.isSafeInteger(claims.expiresAt) || claims.expiresAt <= nowSeconds
    || !Number.isSafeInteger(claims.issuedAt) || claims.issuedAt > nowSeconds + 60
    || !normalizedDomains.includes(domain)) throw new Error('ENTERPRISE_OIDC_CLAIMS_INVALID');
  return { issuer: claims.issuer, subject: claims.subject, email, domain };
}

export function resolveEnterpriseIdentityBinding(input: {
  identity: EnterpriseIdentity;
  existingUserId?: string | null;
  authenticatedUserId?: string | null;
  explicitLinkApproved?: boolean;
}): EnterpriseIdentityBinding {
  if (input.existingUserId && input.authenticatedUserId && input.existingUserId === input.authenticatedUserId) {
    return { kind: 'existing_identity', identity: input.identity, userId: input.existingUserId };
  }
  if (input.existingUserId) {
    if (!input.authenticatedUserId || input.explicitLinkApproved !== true) throw new Error('ENTERPRISE_OIDC_EXPLICIT_LINK_REQUIRED');
    throw new Error('ENTERPRISE_OIDC_ACCOUNT_LINK_CONFLICT');
  }
  if (input.authenticatedUserId) return { kind: 'explicit_link_required', identity: input.identity };
  return { kind: 'new_identity', identity: input.identity };
}

export function enterpriseSsoRequired(email: string, verifiedDomains: readonly string[]): boolean {
  const domain = email.trim().toLowerCase().split('@')[1] ?? '';
  return verifiedDomains.map(normalizeDomain).some((value) => value === domain);
}
