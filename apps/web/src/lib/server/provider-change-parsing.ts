import { createHash } from 'node:crypto';
import { DEDICATED_TIER_2_PROVIDERS, DEDICATED_TIER_3_PROVIDERS, getProviderChangelogProfile, parseDedicatedProviderChangelog, parseTier1ProviderChangelog, TIER_1_PROVIDERS, type DedicatedProvider, type Tier1Provider } from './provider-changelog-adapters.js';
import type { ProviderChangeSource } from './provider-change-monitor.js';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export type StructuredChange = {
  key: string;
  title: string;
  description: string;
  sourceLocator: string;
  payload: Record<string, unknown>;
};

export type ParserStatus = 'structured' | 'review-only';
function decodeHtml(value: string): string {
  return value.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#x27;/gi, "'").replace(/&#39;/gi, "'");
}

/**
 * OpenAI publishes deprecations as factual model/date/replacement tables.
 * This parser extracts only rows with a model and shutdown date; it never
 * invents an operation, package, or version scope.
 */
function parseOpenAiDeprecations(source: ProviderChangeSource, body: string): StructuredChange[] {
  const text = decodeHtml(body.replace(/<code[^>]*>(.*?)<\/code>/gis, '`$1`').replace(/<\/tr>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '));
  const changes: StructuredChange[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    const dateMatch = line.match(/(\d{4}-\d{2}-\d{2}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+\d{4})/i);
    const models = [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1]).filter((value): value is string => Boolean(value));
    if (!dateMatch || models.length < 1 || /shutdown date|model \/ system|recommended replacement/i.test(line)) continue;
    const affectedModel = models[0];
    if (!affectedModel || affectedModel.includes('://') || affectedModel.length > 150) continue;
    const replacement = models.length > 1 ? models[models.length - 1] : undefined;
    const key = `openai-model-${sha256(`${affectedModel}:${dateMatch[1]}`).slice(0, 24)}`;
    changes.push({
      key,
      title: `OpenAI model deprecation: ${affectedModel}`,
      description: line.slice(0, 2_000),
      sourceLocator: `${source.sourceUrl}#${key}`,
      payload: {
        changeId: key,
        title: `OpenAI model deprecation: ${affectedModel}`,
        sourceTitle: 'OpenAI API deprecations',
        description: line.slice(0, 2_000),
        changeType: 'model_retired',
        applicabilityScope: { dimensions: ['provider', 'model'] },
        affectedModels: [affectedModel],
        ...(replacement && replacement !== affectedModel ? { replacement: { model: replacement } } : {}),
        sourceFacts: [`The official deprecations page lists ${affectedModel} with shutdown date ${dateMatch[1]}.`],
        unknowns: ['Package and call-site scope must be confirmed during review.'],
        severity: 'high',
      },
    });
  }
  return changes;
}

function sourceText(body: string): string {
  return decodeHtml(body
    .replace(/<code[^>]*>(.*?)<\/code>/gis, '`$1`')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ');
}

function boundedIdentifier(value: string | undefined, maxLength = 160): string | undefined {
  const normalized = value?.replace(/[.,;:()[\]{}]+$/g, '').trim();
  return normalized && normalized.length <= maxLength && !/^https?:\/\//i.test(normalized) ? normalized : undefined;
}

function normalizeDateToken(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = new Date(value.replaceAll('/', '-'));
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString().slice(0, 10);
}

/**
 * Conservative shared parser for the other official sources. It emits a
 * typed candidate only when the source contains both a high-confidence
 * lifecycle verb and a concrete API identifier. Otherwise the caller keeps
 * the source as an unstructured review candidate.
 */
function parseHighConfidenceProviderChanges(source: ProviderChangeSource, body: string): StructuredChange[] {
  const text = sourceText(body);
  const profile = getProviderChangelogProfile(source.providerId);
  const changes: StructuredChange[] = [];
  const lines = text.split(/\n+/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  for (const line of lines) {
    const lifecycle = line.match(/\b(deprecat(?:ed|ion)|sunset|retir(?:ed|ing)|removed|removal|no longer supported|breaking change)\b/i);
    if (!lifecycle) continue;
    const profiledIdentifierKind = profile?.identifierKind;
    const date = line.match(/\b(20\d{2}[-/]\d{1,2}[-/]\d{1,2}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+20\d{2})\b/i)?.[1];
    const codeTokens = [...line.matchAll(/`([^`]+)`/g)].map((match) => boundedIdentifier(match[1])).filter((value): value is string => Boolean(value));
    const profiledToken = profile?.identifierPatterns
      .flatMap((pattern) => {
        const codeToken = codeTokens.find((token) => {
          pattern.lastIndex = 0;
          return pattern.test(token);
        });
        return codeToken ?? line.match(pattern)?.[0] ?? [];
      })
      .find((value): value is string => Boolean(value));
    if (profiledToken && !codeTokens.includes(profiledToken)) codeTokens.push(profiledToken);
    const endpoint = line.match(/\/(?:v\d+\/)?[A-Za-z0-9_.{}:-]+(?:\/[A-Za-z0-9_.{}:-]+){1,8}/)?.[0];
    const model = codeTokens.find((token) => /(?:^|[-_.:/])(?:gpt|claude|gemini|llama|mistral|command|sonnet|opus|turbo|model)[-_:.]/i.test(token));
    const apiVersion = profiledIdentifierKind === 'api_version'
      ? profiledToken
      : line.match(/\b(?:20\d{2}[-/]\d{1,2}[-/]\d{1,2}|\d{4}-\d{2}-\d{2})\b/)?.[0];
    let changeType: 'parameter_removed' | 'endpoint_removed' | 'model_retired' | 'api_version_retired' | 'enum_changed';
    let dimensions: string[];
    let affectedModels: string[] = [];
    let affectedEndpoints: string[] = [];
    let affectedParameters: string[] = [];
    let apiVersionMetadata: Record<string, string> | undefined;
    let enumMetadata: Record<string, unknown> | undefined;
    let keyValue: string | undefined;
    if (model) {
      changeType = 'model_retired';
      dimensions = ['provider', 'model'];
      affectedModels = [model];
      keyValue = model;
    } else if (endpoint && /endpoint|route|path|url/i.test(line)) {
      changeType = 'endpoint_removed';
      dimensions = ['provider', 'endpoint'];
      affectedEndpoints = [endpoint];
      keyValue = endpoint;
    } else if (apiVersion && /version|api[- ]?date|release/i.test(line)) {
      changeType = 'api_version_retired';
      dimensions = ['provider', 'api_version'];
      apiVersionMetadata = { version: apiVersion };
      keyValue = apiVersion;
    } else if (/\bparameter\b|\bfield\b|\bargument\b|\bproperty\b/i.test(line) && codeTokens[0]) {
      changeType = 'parameter_removed';
      dimensions = ['provider', 'parameter', 'operation'];
      affectedParameters = [codeTokens[0]];
      keyValue = codeTokens[0];
    } else if (/\benum\b|\bvalue\b|\bconstant\b/i.test(line) && codeTokens[0]) {
      changeType = 'enum_changed';
      dimensions = ['provider', 'enum'];
      enumMetadata = { name: codeTokens[0], removedValues: [], addedValues: [] };
      keyValue = codeTokens[0];
    } else if (profiledToken) {
      const identifierKind = profiledIdentifierKind ?? 'operation';
      if (identifierKind === 'model') {
        changeType = 'model_retired';
        dimensions = ['provider', 'model'];
        affectedModels = [profiledToken];
      } else if (identifierKind === 'endpoint') {
        changeType = 'endpoint_removed';
        dimensions = ['provider', 'endpoint'];
        affectedEndpoints = [profiledToken];
      } else if (identifierKind === 'api_version') {
        changeType = 'api_version_retired';
        dimensions = ['provider', 'api_version'];
        apiVersionMetadata = { version: profiledToken };
      } else if (identifierKind === 'service') {
        changeType = 'endpoint_removed';
        dimensions = ['provider', 'resource'];
        keyValue = profiledToken;
      } else {
        // Provider profiles identify an SDK operation, not a parameter. Use
        // endpoint_removed with an operation target so the shared scope
        // validator can approve it without inventing package/version data.
        changeType = 'endpoint_removed';
        dimensions = ['provider', 'operation'];
      }
      keyValue = keyValue ?? profiledToken;
    } else {
      continue;
    }
    const fingerprintKey = `${source.providerId}:${changeType}:${keyValue}:${date ?? line}`;
    const key = `${source.providerId}-detected-${sha256(fingerprintKey).slice(0, 24)}`;
    const description = line.slice(0, 2_000);
    changes.push({
      key,
      title: `${source.displayName} ${changeType.replaceAll('_', ' ')}: ${keyValue}`,
      description,
      sourceLocator: `${source.sourceUrl}#${key}`,
      payload: {
        changeId: key,
        title: `${source.displayName} ${changeType.replaceAll('_', ' ')}: ${keyValue}`,
        sourceTitle: `${source.displayName} official change source`,
        description,
        changeType,
        applicabilityScope: { dimensions },
        affectedModels,
        affectedEndpoints,
        affectedParameters,
        ...(profiledIdentifierKind === 'service' ? { affectedResources: [profiledToken] } : {}),
        apiOperationPatterns: dimensions.includes('operation') ? [keyValue ?? 'unknown-operation'] : [],
        ...(apiVersionMetadata ? { apiVersionMetadata } : {}),
        ...(enumMetadata ? { enumMetadata } : {}),
        ...(normalizeDateToken(date) ? { removalAt: normalizeDateToken(date) } : {}),
        sourceFacts: [`The official ${source.displayName} source contains a ${lifecycle[1]} notice for ${keyValue}.`],
        unknowns: ['Package, version range, and exact call-site scope require human review.'],
        severity: 'high',
      },
    });
  }
  return changes.slice(0, 25);
}

function parseStructuredChanges(source: ProviderChangeSource, body: string): { changes: StructuredChange[]; parserStatus: ParserStatus } {
  if ((TIER_1_PROVIDERS as readonly string[]).includes(source.providerId)) {
    return { parserStatus: 'structured', changes: parseTier1ProviderChangelog(source.providerId as Tier1Provider, body, { sourceUrl: source.sourceUrl }).changes.map((change) => {
      const identifiers = change.identifiers;
      const affectedEndpoints = identifiers.filter((item) => item.kind === 'endpoint').map((item) => item.value);
      const affectedParameters = identifiers.filter((item) => item.kind === 'parameter').map((item) => item.value);
      const affectedModels = identifiers.filter((item) => item.kind === 'model').map((item) => item.value);
      const affectedResources = identifiers.filter((item) => item.kind === 'service').map((item) => item.value);
      const apiOperationPatterns = [...new Set(identifiers
        .filter((item) => item.kind === 'sdk_method')
        .flatMap((item) => [item.value, item.value.split('.').at(-1)]).filter((value): value is string => Boolean(value)))];
      const apiVersion = identifiers.find((item) => item.kind === 'api_version')?.value;
      const apiVersionMetadata = apiVersion ? { version: apiVersion } : undefined;
      const replacement = change.replacement;
      // Adapter-specific names are normalized at the reviewed-registry boundary.
      // The shared contract intentionally uses provider-neutral compatibility types.
      const normalizedChangeType = change.changeType === 'sdk_method_removed'
        ? 'method_removed'
        : change.changeType === 'service_deprecated'
          ? 'endpoint_removed'
          : change.changeType;
      const dimensions = identifiers
        .filter((item) => item.kind !== 'service' || change.changeType === 'service_deprecated')
        .map((item) => item.kind === 'sdk_method' ? 'operation' : item.kind === 'service' ? 'resource' : item.kind);
      const key = change.id;
      return {
        key,
        title: change.title,
        description: change.evidence.excerpt,
        sourceLocator: `${source.sourceUrl}#${change.evidence.locator}`,
        payload: {
          changeId: key,
          title: change.title,
          sourceTitle: `${source.displayName} official change source`,
          description: change.evidence.excerpt,
          changeType: normalizedChangeType,
          applicabilityScope: { dimensions: ['provider', ...new Set(dimensions)] },
          affectedModels,
          affectedEndpoints,
          affectedParameters,
          affectedResources,
          apiOperationPatterns,
          ...(apiVersionMetadata ? { apiVersionMetadata } : {}),
          ...(replacement ? { replacement: { [replacement.kind === 'model' ? 'model' : replacement.kind === 'endpoint' ? 'endpoint' : replacement.kind === 'sdk_method' ? 'operation' : 'service']: replacement.value } } : {}),
          ...(change.dates.announced ? { publishedAt: change.dates.announced } : {}),
          ...(change.dates.effective ? { removalAt: change.dates.effective } : {}),
          sourceFacts: [change.evidence.excerpt],
          unknowns: ['Package, version range, and exact call-site scope require human review.'],
          severity: 'high',
        },
      } satisfies StructuredChange;
    }) };
  }
  if ([...DEDICATED_TIER_2_PROVIDERS, ...DEDICATED_TIER_3_PROVIDERS].includes(source.adapterId as DedicatedProvider)) {
    return { parserStatus: 'structured', changes: parseDedicatedProviderChangelog(source.adapterId as DedicatedProvider, body, { sourceUrl: source.sourceUrl }).changes.map((change) => {
      const identifiers = change.identifiers;
      const affectedEndpoints = identifiers.filter((item) => item.kind === 'endpoint').map((item) => item.value);
      const affectedParameters = identifiers.filter((item) => item.kind === 'parameter').map((item) => item.value);
      const affectedResources = identifiers.filter((item) => item.kind === 'service').map((item) => item.value);
      const apiVersion = identifiers.find((item) => item.kind === 'api_version')?.value;
      const apiVersionMetadata = apiVersion ? { version: apiVersion } : undefined;
      const replacement = change.replacement;
      const normalizedChangeType = change.changeType === 'sdk_method_removed' ? 'endpoint_removed' : change.changeType === 'service_deprecated' ? 'endpoint_removed' : change.changeType;
      const dimensions = identifiers.map((item) => item.kind === 'sdk_method' ? 'operation' : item.kind === 'service' ? 'resource' : item.kind);
      return {
        key: change.id,
        title: change.title,
        description: change.evidence.excerpt,
        sourceLocator: `${source.sourceUrl}#${change.evidence.locator}`,
        payload: {
          changeId: change.id,
          title: change.title,
          sourceTitle: `${source.displayName} official change source`,
          description: change.evidence.excerpt,
          changeType: normalizedChangeType,
          applicabilityScope: { dimensions: ['provider', ...new Set(dimensions)] },
          affectedModels: [],
          affectedEndpoints,
          affectedParameters,
          affectedResources,
          apiOperationPatterns: identifiers.filter((item) => item.kind === 'sdk_method').map((item) => item.value),
          ...(apiVersionMetadata ? { apiVersionMetadata } : {}),
          ...(replacement ? { replacement: { [replacement.kind === 'endpoint' ? 'endpoint' : replacement.kind === 'sdk_method' ? 'operation' : replacement.kind === 'service' ? 'service' : replacement.kind]: replacement.value } } : {}),
          ...(change.dates.effective ? { removalAt: change.dates.effective } : {}),
          sourceFacts: [change.evidence.excerpt],
          unknowns: ['Package, version range, and exact call-site scope require human review.'],
          severity: 'high',
        },
      } satisfies StructuredChange;
    }) };
  }
  if (source.adapterId === 'openai') return { parserStatus: 'structured', changes: parseOpenAiDeprecations(source, body) };
  return { parserStatus: 'structured', changes: parseHighConfidenceProviderChanges(source, body) };
}

/**
 * Parses a captured provider document without network or database side effects.
 * This is used by deterministic tests and replay tooling; persistence remains
 * owned by refreshProviderChangelog().
 */
export function parseProviderChangelogSource(source: ProviderChangeSource, body: string): { changes: readonly StructuredChange[]; parserStatus: ParserStatus } {
  return parseStructuredChanges(source, body);
}
