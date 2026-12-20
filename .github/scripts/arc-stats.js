// Keep raw kubelet responses, names, addresses and errors out of the hosted log.
const mib = 1024 ** 2;
const display = (n, divisor = 1) =>
  Number.isFinite(n) && n >= 0 ? (n / divisor).toFixed(1) : "n/a";

function capacity(node, field) {
  function quantity(text) {
    const match = /^(\d+(?:\.\d+)?)(m|Ki|Mi|Gi|Ti)?$/.exec(text);
    if (!match) return NaN;
    const scale = { m: 0.001, Ki: 1024, Mi: mib, Gi: 1024 ** 3, Ti: 1024 ** 4 };
    return Number(match[1]) * (match[2] ? scale[match[2]] : 1);
  }
  const total = quantity(node?.status?.capacity?.[field]);
  const available = quantity(node?.status?.allocatable?.[field]);
  const divisor = field === "cpu" ? 0.001 : mib;
  return display(available, divisor) + "/" + display(total - available, divisor);
}

function placement(pod, node) {
  const elapsed = (time) =>
    display(Date.parse(time) - Date.parse(pod.metadata.creationTimestamp), 1000);
  const transition = (type) =>
    pod.status.conditions.find((c) => c.type === type && c.status === "True")?.lastTransitionTime;
  const started = pod.status.containerStatuses?.[0]?.state?.running?.startedAt;
  return [
    "Seconds from creation to scheduling " + elapsed(transition("PodScheduled")),
    "container start " + elapsed(started),
    "Ready " + elapsed(transition("Ready")),
    "node allocatable/reserved CPU (m) " + capacity(node, "cpu"),
    "memory (MiB) " + capacity(node, "memory"),
    "ephemeral (MiB) " + capacity(node, "ephemeral-storage"),
  ].join(", ");
}

function sample(pod, read) {
  try {
    const { node, pods } = read(pod.spec.nodeName);
    if (node.nodeName !== pod.spec.nodeName || !pod.metadata.uid) return "unavailable";
    const probe = pods.find(
      ({ podRef }) => podRef?.namespace === "arc-runners" && podRef.uid === pod.metadata.uid,
    );
    return [
      "CPU (m) node/pod " +
        display(node.cpu?.usageNanoCores, 1e6) +
        "/" +
        display(probe?.cpu?.usageNanoCores, 1e6),
      "working set (MiB) node/pod " +
        display(node.memory?.workingSetBytes, mib) +
        "/" +
        display(probe?.memory?.workingSetBytes, mib),
      "pod ephemeral used (MiB) " + display(probe?.["ephemeral-storage"]?.usedBytes, mib),
      "node/image filesystem free (MiB) " +
        display(node.fs?.availableBytes, mib) +
        "/" +
        display(node.runtime?.imageFs?.availableBytes, mib),
    ].join(", ");
  } catch {
    return "unavailable";
  }
}

export function reportPreflight(
  pods,
  nodes,
  submitted,
  read,
  { wait = Bun.sleepSync, log = console.log } = {},
) {
  log(
    "Seconds from Job submission to observing all pods Ready " +
      display(performance.now() - submitted, 1000),
  );
  for (const [i, pod] of pods.entries()) {
    const node = nodes.find((n) => n.metadata.name === pod.spec.nodeName);
    log("Probe " + (i + 1) + ". " + placement(pod, node));
  }
  // Each summary call is bounded to five seconds. Preserve cleanup time
  // inside the Job's three-minute deadline even on a slow cold start.
  for (const round of [1, 2]) {
    const pause = round === 1 ? 0 : 12_000;
    if (performance.now() + pause + pods.length * 5_000 > submitted + 155_000) {
      log("Remaining kubelet samples unavailable within the time budget.");
      break;
    }
    if (pause) wait(pause);
    for (const [i, pod] of pods.entries()) {
      log("Probe " + (i + 1) + " sample " + round + ". " + sample(pod, read));
    }
  }
}
