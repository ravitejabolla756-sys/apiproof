# Repository compatibility policy

Repositories may opt into a commit-bound policy at `.apiproof/compatibility-policy.json`:

```json
{
  "schemaVersion": 1,
  "requiredProviders": ["stripe"],
  "blockOnSeverity": ["high", "critical"]
}
```

The file is parsed as bounded data; it is never executed or passed to an external service. Unknown fields, unsupported versions, duplicate values, oversized content, and locally uncommitted policy files make local analysis incomplete. The remote scan reader retrieves only this exact hidden path; other hidden files remain outside the allowlist.

Policy evaluation runs on the shared productization scan result. It reports `PASS` or `FAIL`, a stable policy digest, missing providers, blocking compatibility findings, and findings that require review. Findings remain in the scan response; policy never suppresses or rewrites them. An incomplete scan, missing required provider, affected result at a configured blocking severity (or without severity), or any `NEEDS_REVIEW` result fails the policy. The CLI returns a failing exit code for an incomplete scan or failed policy. Removing a provider from `requiredProviders` changes only provider-presence enforcement; it does not affect the scanner's analysis scope or evidence-completeness rules.

This contract is informational and local to scan evaluation. It does not modify database policy, tenant authorization, scan scheduling, or release gates. Automated CI enforcement and exports are separate integration work; a `PASS` is not a production or migration approval.
