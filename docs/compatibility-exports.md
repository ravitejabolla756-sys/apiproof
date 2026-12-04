# Compatibility report exports

Use the CLI to scan one clean repository commit and serialize the same shared engine result:

```text
apiproof compat-export C:\path\to\repository --format json
apiproof compat-export C:\path\to\repository --format markdown
apiproof compat-export C:\path\to\repository --format sarif
apiproof compat-export C:\path\to\repository --format csv
```

JSON retains structured evidence, snapshot completeness and any repository policy evaluation. Markdown is suitable for review. SARIF 2.1.0 emits affected and review-required results with severity, source locations, provider/change rules and commit/policy metadata. CSV includes one row per compatibility result, including unaffected and review states; potentially executable spreadsheet-cell prefixes are escaped.

Each format is capped at 10 MiB. Source text, secrets and raw snippets are not exported. Incomplete analysis and failed repository policy preserve a nonzero CLI exit code while still writing the report, so automation can retain the evidence. Exports are analysis artifacts and do not authorize migrations or repository writes.
