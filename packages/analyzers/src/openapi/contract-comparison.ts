import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';

const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const MAX_OPERATIONS = 500;
const MAX_NODES = 20_000;
const MAX_DEPTH = 128;
const MAX_PATH_ITEMS = 10_000;
const METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

export type OpenApiAnalysisStatus = 'COMPLETE' | 'INCOMPLETE' | 'FAILED';
export type OpenApiChangeSeverity = 'BREAKING' | 'NON_BREAKING' | 'UNKNOWN';
export interface OpenApiContractSource { repositoryId: string; sha: string; path: string; blobSha: string; commitBlobSha: string; content: string }
export interface OpenApiContractChange { path: string; severity: OpenApiChangeSeverity; kind: string; before?: unknown; after?: unknown }
export interface OpenApiContractComparison {
  status: OpenApiAnalysisStatus; repositoryId: string; beforeSha: string; afterSha: string;
  beforeDigest: string; afterDigest: string; beforeBlobSha: string; afterBlobSha: string; changes: OpenApiContractChange[];
  breakingCount: number; nonBreakingCount: number; unknownCount: number; limitations: string[];
}
type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
function gitBlobSha(source: OpenApiContractSource): string {
  const content = Buffer.from(source.content, 'utf8');
  const algorithm = source.sha.length === 64 ? 'sha256' : 'sha1';
  return createHash(algorithm).update(`blob ${content.length}\0`, 'utf8').update(content).digest('hex');
}

function read(source: OpenApiContractSource): { value?: Obj; error?: string } {
  if (Buffer.byteLength(source.content, 'utf8') > MAX_DOCUMENT_BYTES) return { error: 'OPENAPI_DOCUMENT_SIZE_LIMIT' };
  let doc: ReturnType<typeof parseDocument>;
  try { doc = parseDocument(source.content, { uniqueKeys: true, prettyErrors: false }); }
  catch { return { error: 'OPENAPI_DOCUMENT_PARSE_FAILED' }; }
  if (doc.errors.length) return { error: 'OPENAPI_DOCUMENT_PARSE_FAILED' };
  let value: unknown;
  try { value = doc.toJS({ maxAliasCount: 0 }); } catch { return { error: 'OPENAPI_DOCUMENT_PARSE_FAILED' }; }
  if (!isObj(value)) return { error: 'OPENAPI_DOCUMENT_ROOT_INVALID' };
  if (typeof value.openapi !== 'string' || !/^3\.(?:0|1)\.\d+(?:[-+].*)?$/.test(value.openapi)) return { error: 'OPENAPI_VERSION_UNSUPPORTED' };
  if (!isObj(value.paths)) return { error: 'OPENAPI_PATHS_MISSING' };
  return { value };
}

function resolveRefs(value: unknown, root: Obj, active: Set<string>, budget: { nodes: number }, limits: Set<string>, depth = 0): unknown {
  if (depth > MAX_DEPTH) { limits.add('OPENAPI_REFERENCE_DEPTH_LIMIT'); return { $depthLimit: true }; }
  if (++budget.nodes > MAX_NODES) { limits.add('OPENAPI_SCHEMA_NODE_LIMIT'); return value; }
  if (Array.isArray(value)) return value.map((item) => resolveRefs(item, root, active, budget, limits, depth + 1));
  if (!isObj(value)) return value;
  if (typeof value.$ref === 'string') {
    const ref = value.$ref;
    if (!ref.startsWith('#/')) { limits.add('OPENAPI_EXTERNAL_REFERENCE_UNSUPPORTED'); return { $unresolvedRef: ref }; }
    if (active.has(ref)) { limits.add('OPENAPI_REFERENCE_CYCLE'); return { $cyclicRef: ref }; }
    const target = ref.slice(2).split('/').map((x) => x.replace(/~1/g, '/').replace(/~0/g, '~')).reduce<unknown>((cur, key) => isObj(cur) ? cur[key] : undefined, root);
    if (target === undefined) { limits.add('OPENAPI_REFERENCE_UNRESOLVED'); return { $unresolvedRef: ref }; }
    const next = new Set(active); next.add(ref);
    const resolved = resolveRefs(target, root, next, budget, limits, depth + 1);
    const siblingEntries = Object.entries(value).filter(([key]) => key !== '$ref');
    if (siblingEntries.length) limits.add('OPENAPI_REFERENCE_SIBLINGS_UNSUPPORTED');
    const siblings = Object.fromEntries(siblingEntries);
    return Object.keys(siblings).length && isObj(resolved) ? { ...resolved, ...siblings } : resolved;
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolveRefs(child, root, active, budget, limits, depth + 1)]));
}

const add = (out: OpenApiContractChange[], path: string, severity: OpenApiChangeSeverity, kind: string, before?: unknown, after?: unknown) => {
  out.push({ path, severity, kind, ...(before === undefined ? {} : { before }), ...(after === undefined ? {} : { after }) });
};

function compareSchema(oldValue: unknown, newValue: unknown, path: string, out: OpenApiContractChange[], budget: { nodes: number }, direction: 'request' | 'response', depth = 0): void {
  if (depth > MAX_DEPTH || ++budget.nodes > MAX_NODES) { add(out, path, 'UNKNOWN', 'comparison-limit'); return; }
  if (!isObj(oldValue) || !isObj(newValue)) {
    if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) add(out, path, 'UNKNOWN', 'schema-shape-changed', oldValue, newValue);
    return;
  }
  const oldTypes = Array.isArray(oldValue.type) ? oldValue.type : typeof oldValue.type === 'string' ? [oldValue.type] : [];
  const newTypes = Array.isArray(newValue.type) ? newValue.type : typeof newValue.type === 'string' ? [newValue.type] : [];
  if (JSON.stringify(oldValue.type) !== JSON.stringify(newValue.type) && (oldValue.type !== undefined || newValue.type !== undefined)) {
    if (oldTypes.length && newTypes.length && newTypes.every((type) => oldTypes.includes(type))) add(out, `${path}.type`, direction === 'request' ? 'BREAKING' : 'NON_BREAKING', 'schema-type-narrowed', oldValue.type, newValue.type);
    else if (oldTypes.length && newTypes.length && oldTypes.every((type) => newTypes.includes(type))) add(out, `${path}.type`, direction === 'request' ? 'NON_BREAKING' : 'BREAKING', 'schema-type-broadened', oldValue.type, newValue.type);
    else add(out, `${path}.type`, 'UNKNOWN', 'schema-type-changed', oldValue.type, newValue.type);
  }
  const oldRequired = Array.isArray(oldValue.required) ? oldValue.required.filter((x): x is string => typeof x === 'string') : [];
  const newRequired = Array.isArray(newValue.required) ? newValue.required.filter((x): x is string => typeof x === 'string') : [];
  for (const property of new Set([...oldRequired, ...newRequired])) {
    if (!oldRequired.includes(property) && newRequired.includes(property)) add(out, `${path}.required.${property}`, direction === 'request' ? 'BREAKING' : 'NON_BREAKING', 'property-became-required');
    if (oldRequired.includes(property) && !newRequired.includes(property)) add(out, `${path}.required.${property}`, direction === 'request' ? 'NON_BREAKING' : 'BREAKING', 'property-no-longer-required');
  }
  const oldProps = isObj(oldValue.properties) ? oldValue.properties : {};
  const newProps = isObj(newValue.properties) ? newValue.properties : {};
  for (const key of Object.keys(oldProps)) {
    if (!(key in newProps)) add(out, `${path}.properties.${key}`, direction === 'response' || oldRequired.includes(key) ? 'BREAKING' : 'UNKNOWN', 'property-removed', oldProps[key]);
    else compareSchema(oldProps[key], newProps[key], `${path}.properties.${key}`, out, budget, direction, depth + 1);
  }
  for (const key of Object.keys(newProps)) if (!(key in oldProps)) add(out, `${path}.properties.${key}`, direction === 'request' && newRequired.includes(key) ? 'BREAKING' : 'NON_BREAKING', 'property-added', undefined, newProps[key]);
  if (Array.isArray(oldValue.enum) || Array.isArray(newValue.enum)) {
    const oldEnum = Array.isArray(oldValue.enum) ? oldValue.enum : [];
    const newEnum = Array.isArray(newValue.enum) ? newValue.enum : [];
    if (oldEnum.some((item) => !newEnum.some((candidate) => JSON.stringify(candidate) === JSON.stringify(item)))) add(out, `${path}.enum`, direction === 'request' ? 'BREAKING' : 'NON_BREAKING', 'enum-value-removed', oldEnum, newEnum);
    else if (newEnum.some((item) => !oldEnum.some((candidate) => JSON.stringify(candidate) === JSON.stringify(item)))) add(out, `${path}.enum`, direction === 'request' ? 'NON_BREAKING' : 'BREAKING', 'enum-value-added', oldEnum, newEnum);
  }
  if (oldValue.items !== undefined || newValue.items !== undefined) compareSchema(oldValue.items, newValue.items, `${path}.items`, out, budget, direction, depth + 1);
  for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties', 'pattern', 'format', 'nullable', 'const', 'uniqueItems']) {
    if (JSON.stringify(oldValue[key]) !== JSON.stringify(newValue[key]) && (oldValue[key] !== undefined || newValue[key] !== undefined)) add(out, `${path}.${key}`, 'UNKNOWN', 'constraint-changed', oldValue[key], newValue[key]);
  }
}

function operations(doc: Obj, limits: Set<string>): Map<string, Obj> {
  const result = new Map<string, Obj>();
  let pathItems = 0;
  for (const [route, pathItem] of Object.entries(doc.paths as Obj)) {
    if (++pathItems > MAX_PATH_ITEMS) { limits.add('OPENAPI_PATH_ITEM_LIMIT'); break; }
    if (!isObj(pathItem)) { limits.add('OPENAPI_PATH_ITEM_INVALID'); continue; }
    if (typeof pathItem.$ref === 'string') limits.add('OPENAPI_PATH_ITEM_REFERENCE_UNSUPPORTED');
    const inherited = Array.isArray(pathItem.parameters) ? pathItem.parameters.filter(isObj) : [];
    for (const [method, value] of Object.entries(pathItem)) {
      if (!METHODS.has(method.toLowerCase())) continue;
      if (!isObj(value)) { limits.add('OPENAPI_OPERATION_INVALID'); continue; }
      if (result.size >= MAX_OPERATIONS) { limits.add('OPENAPI_OPERATION_LIMIT'); break; }
      const ownParameters = Array.isArray(value.parameters) ? value.parameters.filter(isObj) : [];
      const ownKeys = new Set(ownParameters.map((parameter) => `${String(parameter.in ?? '?')}:${String(parameter.name ?? '?')}`));
      result.set(`${method.toUpperCase()} ${route}`, { ...value, servers: value.servers ?? pathItem.servers, parameters: [...inherited.filter((parameter) => !ownKeys.has(`${String(parameter.in ?? '?')}:${String(parameter.name ?? '?')}`)), ...ownParameters] });
    }
  }
  return result;
}

function markUnsupportedFeatures(value: unknown, limits: Set<string>, budget: { nodes: number; exhausted?: boolean }, depth = 0): void {
  if (budget.exhausted) return;
  if (depth > MAX_DEPTH) { limits.add('OPENAPI_DOCUMENT_DEPTH_LIMIT'); return; }
  if (++budget.nodes > MAX_NODES) { budget.exhausted = true; limits.add('OPENAPI_DOCUMENT_NODE_LIMIT'); return; }
  if (Array.isArray(value)) {
    for (const child of value) {
      markUnsupportedFeatures(child, limits, budget, depth + 1);
      if (budget.exhausted) return;
    }
    return;
  }
  if (!isObj(value)) return;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    if (['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'contains', 'propertyNames', 'dependentSchemas', 'dependentRequired', 'unevaluatedItems', 'minContains', 'maxContains', 'patternProperties', 'additionalProperties', 'unevaluatedProperties', 'discriminator', '$dynamicRef', '$recursiveRef', 'xml', 'encoding', 'headers'].includes(key)) limits.add('OPENAPI_SCHEMA_OR_WIRE_FEATURE_UNSUPPORTED');
    if (key === 'callbacks' || key === 'links') limits.add('OPENAPI_CALLBACK_OR_LINK_UNSUPPORTED');
    if (key === 'webhooks') limits.add('OPENAPI_WEBHOOK_UNSUPPORTED');
    markUnsupportedFeatures(value[key], limits, budget, depth + 1);
    if (budget.exhausted) return;
  }
}

function validateSupportedShape(document: Obj, limits: Set<string>): void {
  const paths = document.paths as Obj;
  const validateSchema = (value: unknown, depth = 0): void => {
    if (depth > MAX_DEPTH || !isObj(value)) { limits.add('OPENAPI_SCHEMA_SHAPE_UNSUPPORTED'); return; }
    if (value.type !== undefined) {
      const types = Array.isArray(value.type) ? value.type : [value.type];
      if (types.some((type) => typeof type !== 'string' || !['null', 'boolean', 'object', 'array', 'number', 'integer', 'string'].includes(type))) limits.add('OPENAPI_SCHEMA_SHAPE_UNSUPPORTED');
    }
    if (value.required !== undefined && (!Array.isArray(value.required) || value.required.some((item) => typeof item !== 'string'))) limits.add('OPENAPI_SCHEMA_SHAPE_UNSUPPORTED');
    if (value.properties !== undefined && !isObj(value.properties)) limits.add('OPENAPI_SCHEMA_SHAPE_UNSUPPORTED');
    if (value.items !== undefined) validateSchema(value.items, depth + 1);
    if (isObj(value.properties)) for (const property of Object.values(value.properties)) validateSchema(property, depth + 1);
    if (value.enum !== undefined && !Array.isArray(value.enum)) limits.add('OPENAPI_SCHEMA_SHAPE_UNSUPPORTED');
    if (value.nullable !== undefined && typeof value.nullable !== 'boolean') limits.add('OPENAPI_SCHEMA_SHAPE_UNSUPPORTED');
  };
  const validateContent = (content: unknown): void => {
    if (!isObj(content)) { limits.add('OPENAPI_CONTENT_SHAPE_UNSUPPORTED'); return; }
    for (const media of Object.values(content)) {
      if (!isObj(media)) { limits.add('OPENAPI_CONTENT_SHAPE_UNSUPPORTED'); continue; }
      if (media.schema !== undefined) validateSchema(media.schema);
    }
  };

  for (const [route, rawPathItem] of Object.entries(paths)) {
    if (!route.startsWith('/') || !isObj(rawPathItem)) { limits.add('OPENAPI_PATH_ITEM_INVALID'); continue; }
    const pathItem = rawPathItem;
    for (const scope of [pathItem, ...Object.values(pathItem).filter(isObj)]) {
      if (scope.parameters !== undefined) {
        if (!Array.isArray(scope.parameters)) { limits.add('OPENAPI_PARAMETER_SHAPE_UNSUPPORTED'); continue; }
        for (const parameter of scope.parameters) {
          if (!isObj(parameter) || typeof parameter.name !== 'string' || typeof parameter.in !== 'string') limits.add('OPENAPI_PARAMETER_SHAPE_UNSUPPORTED');
          else {
            if (parameter.in === 'path' && parameter.required !== true) limits.add('OPENAPI_PARAMETER_SHAPE_UNSUPPORTED');
            if (parameter.schema !== undefined) validateSchema(parameter.schema);
          }
        }
      }
    }
    for (const [method, rawOperation] of Object.entries(pathItem)) {
      if (!METHODS.has(method.toLowerCase())) continue;
      if (!isObj(rawOperation)) { limits.add('OPENAPI_OPERATION_INVALID'); continue; }
      if (!isObj(rawOperation.responses) || Object.keys(rawOperation.responses).length === 0) limits.add('OPENAPI_RESPONSES_MISSING_OR_INVALID');
      else for (const response of Object.values(rawOperation.responses)) {
        if (!isObj(response)) { limits.add('OPENAPI_RESPONSE_SHAPE_UNSUPPORTED'); continue; }
        if (response.content !== undefined) validateContent(response.content);
      }
      if (rawOperation.requestBody !== undefined) {
        if (!isObj(rawOperation.requestBody) || !isObj(rawOperation.requestBody.content)) limits.add('OPENAPI_REQUEST_BODY_SHAPE_UNSUPPORTED');
        else validateContent(rawOperation.requestBody.content);
      }
    }
  }
}

function compareOperation(oldOp: Obj, newOp: Obj, key: string, out: OpenApiContractChange[], budget: { nodes: number }, limits: Set<string>): void {
  const oldParams = Array.isArray(oldOp.parameters) ? oldOp.parameters.filter(isObj) : [];
  const newParams = Array.isArray(newOp.parameters) ? newOp.parameters.filter(isObj) : [];
  const id = (p: Obj) => `${String(p.in ?? '?')}:${String(p.name ?? '?')}`;
  const newById = new Map(newParams.map((p) => [id(p), p]));
  const oldById = new Map(oldParams.map((p) => [id(p), p]));
  for (const p of oldParams) {
    const name = id(p); const next = newById.get(name);
    if (!next) add(out, `${key}.parameters.${name}`, p.required === true ? 'BREAKING' : 'UNKNOWN', 'parameter-removed', p);
    else {
      if (p.required !== true && next.required === true) add(out, `${key}.parameters.${name}.required`, 'BREAKING', 'parameter-became-required');
      if (p.required === true && next.required !== true) add(out, `${key}.parameters.${name}.required`, 'NON_BREAKING', 'parameter-no-longer-required');
      if (p.content !== undefined || next.content !== undefined) limits.add('OPENAPI_PARAMETER_CONTENT_UNSUPPORTED');
      for (const field of ['style', 'explode', 'allowReserved', 'allowEmptyValue']) {
        if (JSON.stringify(p[field]) !== JSON.stringify(next[field]) && (p[field] !== undefined || next[field] !== undefined)) add(out, `${key}.parameters.${name}.${field}`, 'UNKNOWN', 'parameter-serialization-changed', p[field], next[field]);
      }
      if (p.schema !== undefined || next.schema !== undefined) compareSchema(p.schema, next.schema, `${key}.parameters.${name}.schema`, out, budget, 'request');
    }
  }
  for (const parameter of newParams) {
    if (!oldById.has(id(parameter))) add(out, `${key}.parameters.${id(parameter)}`, parameter.required === true ? 'BREAKING' : 'NON_BREAKING', 'parameter-added');
  }
  const oldBody = isObj(oldOp.requestBody) ? oldOp.requestBody : undefined;
  const newBody = isObj(newOp.requestBody) ? newOp.requestBody : undefined;
  if (!oldBody && newBody?.required === true) add(out, `${key}.requestBody`, 'BREAKING', 'required-request-body-added');
  if (oldBody && !newBody && oldBody.required === true) add(out, `${key}.requestBody`, 'BREAKING', 'required-request-body-removed');
  if (oldBody && newBody && oldBody.required !== true && newBody.required === true) add(out, `${key}.requestBody`, 'BREAKING', 'request-body-became-required');
  if (oldBody?.required === true && newBody && newBody.required !== true) add(out, `${key}.requestBody`, 'NON_BREAKING', 'request-body-no-longer-required');
  const oldReqContent = isObj(oldBody?.content) ? oldBody.content : {};
  const newReqContent = isObj(newBody?.content) ? newBody.content : {};
  for (const media of Object.keys(oldReqContent)) {
    if (newReqContent[media] === undefined) add(out, `${key}.requestBody.content.${media}`, 'BREAKING', 'request-media-removed');
    else if (isObj(oldReqContent[media]) && isObj(newReqContent[media])) compareSchema(oldReqContent[media].schema, newReqContent[media].schema, `${key}.requestBody.content.${media}.schema`, out, budget, 'request');
  }
  for (const media of Object.keys(newReqContent)) if (oldReqContent[media] === undefined) add(out, `${key}.requestBody.content.${media}`, 'NON_BREAKING', 'request-media-added');
  const oldResponses = isObj(oldOp.responses) ? oldOp.responses : {};
  const newResponses = isObj(newOp.responses) ? newOp.responses : {};
  for (const code of Object.keys(oldResponses)) {
    const oldResponse = oldResponses[code]; const newResponse = newResponses[code];
    if (newResponse === undefined) { add(out, `${key}.responses.${code}`, /^2\d\d$/.test(code) ? 'BREAKING' : 'UNKNOWN', 'response-removed'); continue; }
    if (!isObj(oldResponse) || !isObj(newResponse)) continue;
    const oldContent = isObj(oldResponse.content) ? oldResponse.content : {};
    const newContent = isObj(newResponse.content) ? newResponse.content : {};
    for (const media of Object.keys(oldContent)) {
      if (newContent[media] === undefined) add(out, `${key}.responses.${code}.content.${media}`, 'BREAKING', 'response-media-removed');
      else if (isObj(oldContent[media]) && isObj(newContent[media])) compareSchema(oldContent[media].schema, newContent[media].schema, `${key}.responses.${code}.content.${media}.schema`, out, budget, 'response');
    }
    for (const media of Object.keys(newContent)) if (oldContent[media] === undefined) add(out, `${key}.responses.${code}.content.${media}`, 'NON_BREAKING', 'response-media-added');
  }
  for (const code of Object.keys(newResponses)) if (oldResponses[code] === undefined) add(out, `${key}.responses.${code}`, 'NON_BREAKING', 'response-added');
  if (JSON.stringify(oldOp.security) !== JSON.stringify(newOp.security)) add(out, `${key}.security`, 'UNKNOWN', 'security-requirements-changed', oldOp.security, newOp.security);
  if (JSON.stringify(oldOp.servers) !== JSON.stringify(newOp.servers)) add(out, `${key}.servers`, 'UNKNOWN', 'operation-server-target-changed', oldOp.servers, newOp.servers);
  if (JSON.stringify(oldOp.operationId) !== JSON.stringify(newOp.operationId)) add(out, `${key}.operationId`, 'UNKNOWN', 'operation-identifier-changed', oldOp.operationId, newOp.operationId);
  if (JSON.stringify(oldOp.callbacks) !== JSON.stringify(newOp.callbacks)) add(out, `${key}.callbacks`, 'UNKNOWN', 'callbacks-changed');
}

/** Deterministic bounded comparison of OpenAPI 3.0/3.1 documents from exact repository commits. */
/**
 * Compare OpenAPI documents fetched at exact repository revisions. The supplied
 * Git blob IDs are checked against the bytes here. `commitBlobSha` must come
 * from an authoritative exact-commit/path lookup (for example, GitHub Contents
 * API with `ref` set to the full commit SHA); the comparator checks that lookup
 * resolves to the same blob as the supplied bytes.
 */
export function compareOpenApiContracts(before: OpenApiContractSource, after: OpenApiContractSource): OpenApiContractComparison {
  const base = { repositoryId: before.repositoryId, beforeSha: before.sha, afterSha: after.sha, beforeDigest: digest(before.content), afterDigest: digest(after.content), beforeBlobSha: before.blobSha, afterBlobSha: after.blobSha };
  const failed = (reason: string | string[]): OpenApiContractComparison => ({ ...base, status: 'FAILED', changes: [], breakingCount: 0, nonBreakingCount: 0, unknownCount: 0, limitations: Array.isArray(reason) ? reason : [reason] });
  if (!before.repositoryId || before.repositoryId !== after.repositoryId || !SHA.test(before.sha) || !SHA.test(after.sha)
    || !SHA.test(before.blobSha) || !SHA.test(after.blobSha) || !SHA.test(before.commitBlobSha) || !SHA.test(after.commitBlobSha)
    || before.blobSha.length !== before.sha.length || after.blobSha.length !== after.sha.length
    || before.commitBlobSha !== before.blobSha || after.commitBlobSha !== after.blobSha
    || gitBlobSha(before) !== before.blobSha || gitBlobSha(after) !== after.blobSha
    || !before.path || before.path !== after.path || before.path.startsWith('/') || before.path.includes('\\') || before.path.split('/').some((part) => part === '..' || part === '.')) {
    return failed('OPENAPI_SOURCE_IDENTITY_MISMATCH');
  }
  const oldDoc = read(before); const newDoc = read(after);
  if (!oldDoc.value || !newDoc.value) return failed([...new Set([oldDoc.error, newDoc.error].filter((x): x is string => Boolean(x)))].sort());
  const limits = new Set<string>(); const changes: OpenApiContractChange[] = [];
  if (oldDoc.value.openapi !== newDoc.value.openapi) limits.add('OPENAPI_SPEC_VERSION_CHANGED');
  if (JSON.stringify(oldDoc.value.servers) !== JSON.stringify(newDoc.value.servers)) add(changes, 'servers', 'UNKNOWN', 'server-target-changed', oldDoc.value.servers, newDoc.value.servers);
  if (JSON.stringify(oldDoc.value.security) !== JSON.stringify(newDoc.value.security)) add(changes, 'security', 'UNKNOWN', 'default-security-changed', oldDoc.value.security, newDoc.value.security);
  const oldSecuritySchemes = isObj(oldDoc.value.components) && isObj(oldDoc.value.components.securitySchemes) ? oldDoc.value.components.securitySchemes : {};
  const newSecuritySchemes = isObj(newDoc.value.components) && isObj(newDoc.value.components.securitySchemes) ? newDoc.value.components.securitySchemes : {};
  if (JSON.stringify(oldSecuritySchemes) !== JSON.stringify(newSecuritySchemes)) add(changes, 'components.securitySchemes', 'UNKNOWN', 'security-schemes-changed', oldSecuritySchemes, newSecuritySchemes);
  markUnsupportedFeatures(oldDoc.value, limits, { nodes: 0 });
  markUnsupportedFeatures(newDoc.value, limits, { nodes: 0 });
  validateSupportedShape(oldDoc.value, limits);
  validateSupportedShape(newDoc.value, limits);
  const oldOps = operations(oldDoc.value, limits); const newOps = operations(newDoc.value, limits);
  const oldRefBudget = { nodes: 0 }; const newRefBudget = { nodes: 0 };
  const oldResolved = new Map([...oldOps].map(([key, op]) => [key, resolveRefs(op, oldDoc.value!, new Set(), oldRefBudget, limits) as Obj]));
  const newResolved = new Map([...newOps].map(([key, op]) => [key, resolveRefs(op, newDoc.value!, new Set(), newRefBudget, limits) as Obj]));
  const comparisonBudget = { nodes: 0 };
  for (const [key, oldOp] of oldResolved) {
    const newOp = newResolved.get(key);
    if (!newOp) add(changes, key, 'BREAKING', 'operation-removed', oldOp);
    else compareOperation(oldOp, newOp, key, changes, comparisonBudget, limits);
  }
  for (const [key, op] of newResolved) if (!oldResolved.has(key)) add(changes, key, 'NON_BREAKING', 'operation-added', undefined, op);
  const sorted = changes.sort((a, b) => a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind));
  const status: OpenApiAnalysisStatus = limits.size || sorted.some((change) => change.kind === 'comparison-limit') ? 'INCOMPLETE' : 'COMPLETE';
  return { ...base, status, changes: sorted,
    breakingCount: sorted.filter((x) => x.severity === 'BREAKING').length,
    nonBreakingCount: sorted.filter((x) => x.severity === 'NON_BREAKING').length,
    unknownCount: sorted.filter((x) => x.severity === 'UNKNOWN').length,
    limitations: [...limits].sort() };
}

export function failedOpenApiContractComparison(repositoryId: string, beforeSha: string, afterSha: string, reason: string): OpenApiContractComparison {
  return {
    status: 'FAILED', repositoryId, beforeSha, afterSha,
    beforeDigest: digest(''), afterDigest: digest(''), beforeBlobSha: '', afterBlobSha: '',
    changes: [], breakingCount: 0, nonBreakingCount: 0, unknownCount: 0, limitations: [reason],
  };
}
