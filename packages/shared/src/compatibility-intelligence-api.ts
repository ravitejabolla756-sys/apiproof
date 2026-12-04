import { z } from 'zod';
import {
  ApplicabilityScopeSchema,
  CompatibilityChangeTypeSchema,
  CompatibilitySeveritySchema,
  ReviewedCompatibilityChangeSchema,
} from './compatibility.js';

/** Stable public projection of one manually reviewed, official compatibility record. */
export const CompatibilityIntelligenceRecordSchema = z.strictObject({
  providerId: ReviewedCompatibilityChangeSchema.shape.providerId,
  changeId: ReviewedCompatibilityChangeSchema.shape.changeId,
  title: ReviewedCompatibilityChangeSchema.shape.title,
  description: ReviewedCompatibilityChangeSchema.shape.description,
  changeType: CompatibilityChangeTypeSchema,
  officialSourceUrl: z.url(),
  sourceType: ReviewedCompatibilityChangeSchema.shape.sourceType,
  publishedAt: z.iso.date().nullable(),
  effectiveAt: z.iso.date().nullable(),
  removalAt: z.iso.date().nullable(),
  severity: CompatibilitySeveritySchema,
  reviewStatus: z.literal('reviewed'),
  provenance: z.literal('official'),
  applicabilityScope: ApplicabilityScopeSchema,
  affectedPackages: z.array(z.string().min(1)).max(50),
  affectedVersionRange: z.string().min(1).nullable(),
  apiOperationPatterns: z.array(z.string().min(1)).max(30),
  parameterConditions: z.array(z.strictObject({
    parameter: z.string().min(1),
    predicate: z.enum(['non-default', 'equals', 'not-equals', 'in', 'not-in']),
    values: z.array(z.union([z.string(), z.number().finite(), z.boolean(), z.null()])).max(30).optional(),
  })).max(30),
  affectedModels: z.array(z.string().min(1)).max(30),
  affectedResources: z.array(z.string().min(1)).max(30),
  affectedEndpoints: z.array(z.string().min(1)).max(30),
  affectedDomains: z.array(z.string().min(1)).max(30),
  authOrHeaderPatterns: z.array(z.string().min(1)).max(30),
  affectedParameters: z.array(z.string().min(1)).max(30),
  affectedResponseFields: z.array(z.string().min(1)).max(30),
  replacement: ReviewedCompatibilityChangeSchema.shape.replacement.nullable(),
  enumMetadata: z.union([z.strictObject({ name: z.string().min(1), removedValues: z.array(z.string().min(1)), addedValues: z.array(z.string().min(1)) }), z.null()]),
  apiVersionMetadata: z.union([z.strictObject({ version: z.string().min(1), replacement: z.string().optional() }), z.null()]),
  evidence: z.array(z.strictObject({ url: z.url(), summary: z.string().min(1).max(2_000), accessedAt: z.iso.date() })).min(1).max(20),
});
export type CompatibilityIntelligenceRecord = z.infer<typeof CompatibilityIntelligenceRecordSchema>;

export const CompatibilityIntelligenceResponseV1Schema = z.strictObject({
  apiVersion: z.literal('v1'),
  dataVersion: z.string().regex(/^[a-f0-9]{64}$/),
  page: z.strictObject({
    limit: z.number().int().min(1).max(100),
    totalRecords: z.number().int().nonnegative(),
    nextCursor: z.string().min(1).max(1024).nullable(),
  }),
  records: z.array(CompatibilityIntelligenceRecordSchema).max(100),
});
export type CompatibilityIntelligenceResponseV1 = z.infer<typeof CompatibilityIntelligenceResponseV1Schema>;
