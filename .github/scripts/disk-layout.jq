# Input: the DiscoveredVolume resources of one node (talosctl get discoveredvolumes -o json).
def mib: . / 1048576 | floor;
map(.spec) as $volumes
| [$volumes[] | select(.type == "partition" and .partition_label == "EPHEMERAL") | .parent_dev_path] as $disks
| if ($disks | length) != 1 then error("expected one EPHEMERAL partition") else $disks[0] end
| . as $disk
| ($volumes[] | select(.dev_path == $disk) | .size) as $size
| [$volumes[] | select(.type == "partition" and .parent_dev_path == $disk)] | sort_by(.offset) as $parts
| "\($machine) \($disk): \($size | mib) MiB",
  ($parts[] | "  \(.partition_label): \(.size | mib) MiB, ends at \(.offset + .size | mib) MiB"),
  "  Not in any partition: \($size - ($parts | map(.size) | add) | mib) MiB, of which \($size - ($parts | map(.offset + .size) | max) | mib) MiB after the last one"
