#!/usr/bin/env bash
# Print the partitions on each node's boot volume, the space outside them and the
# kernel modules that Piraeus needs.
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
	if modules=$(talosctl --nodes "${machine}" get kernelmodulestatuses --output json 2>/dev/null); then
		if ! jq -ers -f .github/scripts/kernel-modules.jq <<<"${modules}"; then
			echo "::error::Kernel modules are missing on ${machine}"
			status=1
		fi
	else
		echo "::error::Could not read the kernel modules of ${machine}"
		status=1
	fi
done
exit "${status}"
