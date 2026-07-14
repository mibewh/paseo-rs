import path from "node:path";

function percentile(sorted, percentileValue) {
  const index = Math.ceil((percentileValue / 100) * sorted.length) - 1;
  return sorted[Math.max(0, index)];
}

export function summarizeSamples(samples) {
  if (samples.length === 0) throw new Error("at least one sample is required");
  if (samples.some((sample) => !Number.isFinite(sample))) {
    throw new Error("samples must be finite");
  }
  const sorted = [...samples].sort((left, right) => left - right);
  const median = percentile(sorted, 50);
  const deviations = sorted.map((sample) => Math.abs(sample - median)).sort((a, b) => a - b);
  return {
    count: sorted.length,
    median,
    p95: percentile(sorted, 95),
    mad: percentile(deviations, 50),
    min: sorted[0],
    max: sorted.at(-1),
  };
}

export function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);

  return new Promise((resolve) => {
    let pendingResolve = resolve;
    let timeout = null;
    const finish = (exited) => {
      if (!pendingResolve) return;
      const settle = pendingResolve;
      pendingResolve = null;
      if (timeout) clearTimeout(timeout);
      child.off("exit", onExit);
      settle(exited);
    };
    const onExit = () => finish(true);
    child.once("exit", onExit);
    timeout = setTimeout(() => finish(false), timeoutMs);
  });
}

export function buildTerminalBenchmarkEnvironment(baseEnvironment, repositoryRoot) {
  return {
    ...baseEnvironment,
    PATH: `${path.join(repositoryRoot, "node_modules/.bin")}${path.delimiter}${baseEnvironment.PATH ?? ""}`,
    PASEO_NODE_INSPECT: "0",
    PASEO_RELAY_ENABLED: "false",
  };
}

export function buildLocalRelayArguments(
  wranglerCliPath,
  relayPort,
  inspectorPort,
  relayStateDirectory,
) {
  return [
    wranglerCliPath,
    "dev",
    "--local",
    "--ip",
    "127.0.0.1",
    "--port",
    String(relayPort),
    "--inspector-port",
    String(inspectorPort),
    "--persist-to",
    relayStateDirectory,
    "--live-reload=false",
    "--show-interactive-dev-session=false",
    "--log-level=warn",
  ];
}
