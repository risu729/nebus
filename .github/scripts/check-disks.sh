#!/usr/bin/env bash
# Print the partitions on each node's boot volume and the space outside them.
# Reads Talos through Omni and changes nothing.
set -euo pipefail

machines=$(bun -e '
  const docs = Bun.YAML.parse(await Bun.file("omni/cluster-template.yaml").text());
  console.log(docs.find(doc => doc.kind === "ControlPlane").machines.join("\n"));
')

for machine in ${machines}; do
	talosctl --nodes "${machine}" get discoveredvolumes --output json |
		jq -ers --arg machine "${machine}" -f .github/scripts/disk-layout.jq
done
