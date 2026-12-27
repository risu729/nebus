# Input: the KernelModuleStatus resources of one node.
# The kernel names loaded modules with underscores. talosctl prints the ID of the
# module `8250` as a number.
(map({key: (.metadata.id | tostring | gsub("-"; "_")), value: .spec.state}) | from_entries) as $states
| ["drbd", "drbd_transport_tcp", "dm_thin_pool"]
| map(select($states[.] | IN("live", "built-in") | not)) as $missing
| if $missing == [] then "  Kernel modules loaded: \(join(", "))"
  else error("kernel modules not loaded: \($missing | join(", "))") end
