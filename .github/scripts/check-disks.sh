#!/usr/bin/env bash
# Print the partitions on each node's boot volume and the space outside them.
# Reads Talos through Omni and changes nothing.
set -euo pipefail

machines=$(bun -e '
  const docs = Bun.YAML.parse(await Bun.file("omni/cluster-template.yaml").text());
  console.log(docs.find(doc => doc.kind === "ControlPlane").machines.join("\n"));
')

status=0
for machine in ${machines}; do
	# talosctl's connection errors contain node addresses, so they stay out of the log.
	if volumes=$(talosctl --nodes "${machine}" get discoveredvolumes --output json 2>/dev/null); then
		jq -ers --arg machine "${machine}" -f .github/scripts/disk-layout.jq <<<"${volumes}" || status=1
	else
		echo "::error::Could not read the volumes of ${machine}"
		status=1
	fi
done
exit "${status}"
