export const PRIORITY_PROVIDER_IDS = [
  'openai', 'anthropic', 'stripe', 'github', 'supabase',
  'twilio', 'google-gemini', 'slack', 'shopify', 'aws',
] as const;

export type PriorityProviderCoverage = {
  providerId: string;
  monitored: boolean;
  discovery: boolean;
  reviewedRuleCount: number;
  verifiedTemplateCount: number;
  status: 'covered' | 'monitored-only' | 'reviewed-only' | 'discovery-only' | 'missing';
};

export function buildPriorityProviderCoverage(input: {
  monitoredProviderIds: Iterable<string>;
  discoveryProviderIds: Iterable<string>;
  reviewedProviderIds: Iterable<string>;
  verifiedTemplateProviderIds?: Iterable<string>;
}): PriorityProviderCoverage[] {
  const monitored = new Set(input.monitoredProviderIds);
  const discovery = new Set(input.discoveryProviderIds);
  const reviewed = [...input.reviewedProviderIds];
  const templates = new Set(input.verifiedTemplateProviderIds ?? []);
  return PRIORITY_PROVIDER_IDS.map((providerId) => {
    const reviewedRuleCount = reviewed.filter((id) => id === providerId).length;
    const verifiedTemplateCount = templates.has(providerId) ? 1 : 0;
    const isMonitored = monitored.has(providerId);
    const isDiscovery = discovery.has(providerId);
    const isReviewed = reviewedRuleCount > 0;
    const status = isMonitored && isReviewed
      ? 'covered'
      : isMonitored
        ? 'monitored-only'
        : isReviewed
          ? 'reviewed-only'
          : isDiscovery
            ? 'discovery-only'
            : 'missing';
    return { providerId, monitored: isMonitored, discovery: isDiscovery, reviewedRuleCount, verifiedTemplateCount, status };
  });
}
