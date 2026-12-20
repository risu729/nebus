# shellcheck shell=bash
# Never query token resources. Only compare IDs internally and report fixed messages.
set -euo pipefail

expected=$(bun -e '
  const docs = Bun.YAML.parse(await Bun.file("omni/cluster-template.yaml").text());
  const ids = docs.find(doc => doc.kind === "ControlPlane").machines;
  if (ids.length !== 3 || new Set(ids).size !== 3) process.exit(1);
  console.log(JSON.stringify(ids.sort()));
')

omnictl get Machines.omni.sidero.dev -o json |
	jq -es --argjson expected "${expected}" 'map(.metadata.id) | sort == $expected' >/dev/null
echo 'Registered Omni machines match the three template IDs.'

omnictl get NodeUniqueTokenStatuses.omni.sidero.dev -o json |
	jq -es --argjson expected "${expected}" '
    map(select(.spec.state == "PERSISTENT" or .spec.state == 1) | .metadata.id)
    | sort == $expected
  ' >/dev/null
echo 'All three machines have persistent individual join credentials.'

omnictl get JoinTokenStatuses.omni.sidero.dev -o json | jq -ers '
  map(select(.spec.name == "nebus")) |
  if length != 1 then error("Review the nebus token inventory")
  else .[0].spec |
    if .state == "REVOKED" or .state == 2 then "Shared nebus token revoked."
    elif .state == "EXPIRED" or .state == 3 then "Shared nebus token expired."
    elif .state == "ACTIVE" or .state == 1 then
      "::warning::Shared nebus token is active. Review retirement before rotating or revoking."
    else error("Unknown join token state") end
  end
'
