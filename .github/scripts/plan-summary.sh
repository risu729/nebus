#!/usr/bin/env bash
# Reads `tofu show -json <plan>` on standard input and prints a Markdown table of the
# resources the plan changes: their addresses and actions only, no attribute values.
set -euo pipefail

jq -r '
  [.resource_changes[]? | select(.change.actions != ["no-op"])] as $changes
  | if ($changes | length) == 0 then
      "No changes."
    else
      "| Resource | Actions |",
      "| --- | --- |",
      ($changes[] | "| `\(.address)` | \(.change.actions | join(", ")) |")
    end
'
