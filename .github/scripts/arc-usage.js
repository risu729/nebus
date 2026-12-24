// One sample is one poll. nodeSamples and missingNodeSamples count individual
// complete and incomplete node reports. Memory is the working set. Each peak
// is for one node or runner, never the sum of simultaneous readings.
// runnersSeen counts distinct UIDs in the filtered pod lists, including runners
// waiting for a host. Only runners on a host need samples. maxRunning excludes
// terminating pods. Failure flags retain observed events across polls.
const mib = 1024 ** 2;
const maxReported = 8;
const valid = (value) => Number.isFinite(value) && value >= 0;

export function usageTracker() {
  const seen = new Set();
  const counts = new Map();
  const totals = {
    samples: 0,
    nodeSamples: 0,
    missingNodeSamples: 0,
    runnersSeen: null,
    maxRunning: null,
    maxNodeCpuMilli: null,
    maxNodeMemoryMiB: null,
    minNodeFsFreeMiB: null,
    minImageFsFreeMiB: null,
    maxRunnerCpuMilli: null,
    maxRunnerMemoryMiB: null,
    maxRunnerEphemeralMiB: null,
    evicted: null,
    restarted: null,
    failed: null,
  };

  // Keep partial extrema, but count a sample only when all its fields exist.
  function measure(key, value, divisor, choose = Math.max) {
    if (!valid(value)) return false;
    const reading = value / divisor;
    totals[key] = choose(totals[key] ?? reading, reading);
    return true;
  }

  function sample(nodes, pods, summaries) {
    totals.samples++;
    const hosts = new Map();
    for (const host of nodes ?? []) {
      const name = host?.metadata?.name;
      if (!name || hosts.has(name)) continue;
      const summary = summaries?.find((entry) => entry?.node?.nodeName === name);
      hosts.set(name, summary);
      const node = summary?.node;
      const complete = [
        measure("maxNodeCpuMilli", node?.cpu?.usageNanoCores, 1e6),
        measure("maxNodeMemoryMiB", node?.memory?.workingSetBytes, mib),
        measure("minNodeFsFreeMiB", node?.fs?.availableBytes, mib, Math.min),
        measure("minImageFsFreeMiB", node?.runtime?.imageFs?.availableBytes, mib, Math.min),
      ].every(Boolean);
      if (complete) totals.nodeSamples++;
      else totals.missingNodeSamples++;
    }

    if (!Array.isArray(pods)) return;
    const current = new Set();
    let running = 0;
    let phasesKnown = true;
    for (const pod of pods) {
      const uid = pod?.metadata?.uid;
      if (!uid || pod.metadata.namespace !== "arc-runners" || current.has(uid)) continue;
      current.add(uid);
      seen.add(uid);
      if (pod.spec?.nodeName && !counts.has(uid)) counts.set(uid, 0);
      const status = pod.status;
      if (status?.phase) {
        if (status.phase === "Running" && !pod.metadata.deletionTimestamp) running++;
        totals.evicted ||= status.reason === "Evicted";
        totals.failed ||= status.phase === "Failed";
      } else phasesKnown = false;
      for (const container of status?.containerStatuses ?? []) {
        if (valid(container?.restartCount)) totals.restarted ||= container.restartCount > 0;
        if (container?.state?.terminated?.exitCode > 0) totals.failed = true;
      }

      const usage = hosts
        .get(pod.spec?.nodeName)
        ?.pods?.find((row) => row?.podRef?.namespace === "arc-runners" && row.podRef.uid === uid);
      const complete = [
        measure("maxRunnerCpuMilli", usage?.cpu?.usageNanoCores, 1e6),
        measure("maxRunnerMemoryMiB", usage?.memory?.workingSetBytes, mib),
        measure("maxRunnerEphemeralMiB", usage?.["ephemeral-storage"]?.usedBytes, mib),
      ].every(Boolean);
      if (complete) counts.set(uid, counts.get(uid) + 1);
    }
    totals.runnersSeen = seen.size;
    if (phasesKnown) totals.maxRunning = Math.max(totals.maxRunning ?? 0, running);
  }

  function report() {
    // runnerNSamples counts complete polls per UID in placement order.
    // Keep the public schema bounded even when the pilot churns through pods.
    const samples = [...counts.values()];
    const result = { ...totals, missingRunnerSamples: samples.includes(0) };
    for (const [index, count] of samples.slice(0, maxReported).entries())
      result["runner" + (index + 1) + "Samples"] = count;
    return result;
  }

  return { sample, report };
}
