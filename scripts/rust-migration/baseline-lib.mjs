import os from "node:os";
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

const terminalMetrics = {
  echoP50Ms: (level) => level.echo?.latencyMs?.p50,
  echoP95Ms: (level) => level.echo?.latencyMs?.p95,
  pingP50Ms: (level) => level.pingMs?.p50,
  pingP95Ms: (level) => level.pingMs?.p95,
  burstDrainMs: (level) => level.burst?.drainMs,
  burstGapP95Ms: (level) => level.burst?.interFrameGapMs?.p95,
  snapshotFrames: (level) => level.burst?.snapshotFrames,
};

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTemporaryDirectory(directory) {
  if (typeof directory !== "string" || !path.isAbsolute(directory)) return false;
  const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(directory));
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

function assertSafePort(port, label) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${label} must be a valid port`);
  }
  if (port === 6767) throw new Error(`${label} uses protected port 6767`);
}

function assertFiniteNonnegative(value, label) {
  if (!Number.isFinite(value)) throw new Error(`${label} must be finite`);
  if (value < 0) throw new Error(`${label} must be nonnegative`);
}

function assertAllNumbersFinite(value, label) {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${label} must contain only finite numbers`);
    return;
  }
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      assertAllNumbersFinite(entry, `${label}[${index}]`);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      assertAllNumbersFinite(entry, `${label}.${key}`);
    }
  }
}

function validateTerminalRuns(runs, expectedCount, outputPath) {
  if (!Array.isArray(runs) || runs.length !== expectedCount) {
    throw new Error(
      `--skip-existing-benchmarks requires ${expectedCount} terminal samples in ${outputPath}`,
    );
  }

  let expectedLevelIds = null;
  for (const [index, run] of runs.entries()) {
    assertAllNumbersFinite(run, `cached terminal sample ${index + 1}`);
    if (!isRecord(run) || run.run !== index + 1) {
      throw new Error(`cached terminal sample ${index + 1} has malformed run metadata`);
    }
    if (typeof run.artifactPath !== "string" || !path.isAbsolute(run.artifactPath)) {
      throw new Error(`cached terminal sample ${index + 1} has a malformed artifact path`);
    }
    assertSafePort(run.port, `cached terminal sample ${index + 1}`);
    if (!isTemporaryDirectory(run.paseoHome)) {
      throw new Error(`cached terminal sample ${index + 1} home must be a temporary directory`);
    }
    if (!Array.isArray(run.levels) || run.levels.length === 0) {
      throw new Error(`cached terminal sample ${index + 1} has malformed levels`);
    }

    const levelIds = run.levels.map((level) => level?.id);
    if (
      levelIds.some((levelId) => typeof levelId !== "string" || levelId.length === 0) ||
      new Set(levelIds).size !== levelIds.length
    ) {
      throw new Error(`cached terminal sample ${index + 1} has malformed level identifiers`);
    }
    expectedLevelIds ??= levelIds;
    if (
      levelIds.length !== expectedLevelIds.length ||
      levelIds.some((levelId, levelIndex) => levelId !== expectedLevelIds[levelIndex])
    ) {
      throw new Error("cached terminal samples must contain the same ordered levels");
    }

    for (const level of run.levels) {
      for (const [metricName, readMetric] of Object.entries(terminalMetrics)) {
        assertFiniteNonnegative(
          readMetric(level),
          `cached terminal sample ${index + 1} level ${level.id} ${metricName}`,
        );
      }
    }
  }

  if (new Set(runs.map((run) => path.resolve(run.paseoHome))).size !== expectedCount) {
    throw new Error("cached terminal samples must use distinct temporary homes");
  }
}

export function summarizeTerminalRuns(runs) {
  const summaries = {};
  for (const levelId of runs[0].levels.map((level) => level.id)) {
    const levels = runs.map((run) => run.levels.find((level) => level.id === levelId));
    summaries[levelId] = Object.fromEntries(
      Object.entries(terminalMetrics).map(([metricName, readMetric]) => [
        metricName,
        summarizeSamples(levels.map(readMetric)),
      ]),
    );
  }
  return summaries;
}

function validateRelay(existing, expectedCount, outputPath) {
  const samples = existing.rawSamples?.relayLatencyMs;
  if (!Array.isArray(samples) || samples.length !== expectedCount) {
    throw new Error(
      `--skip-existing-benchmarks requires ${expectedCount} relay samples in ${outputPath}`,
    );
  }
  for (const [index, sample] of samples.entries()) {
    assertFiniteNonnegative(sample, `cached relay sample ${index + 1}`);
  }

  const isolation = existing.isolation?.relay;
  if (
    !isRecord(isolation) ||
    isolation.stateDirectoriesDistinct !== true ||
    isolation.cleaned !== true
  ) {
    throw new Error("cached relay isolation metadata is missing or malformed");
  }
  assertSafePort(isolation.relayPort, "cached relay service");
  assertSafePort(isolation.relayInspectorPort, "cached relay inspector");
  assertSafePort(isolation.daemonPort, "cached relay daemon");
  if (
    new Set([isolation.relayPort, isolation.relayInspectorPort, isolation.daemonPort]).size !== 3
  ) {
    throw new Error("cached relay service, inspector, and daemon ports must be distinct");
  }
  if (
    !isTemporaryDirectory(isolation.relayStateDirectory) ||
    !isTemporaryDirectory(isolation.paseoHome)
  ) {
    throw new Error("cached relay state and daemon home must be temporary directories");
  }
  if (path.resolve(isolation.relayStateDirectory) === path.resolve(isolation.paseoHome)) {
    throw new Error("cached relay and daemon must use distinct state directories");
  }

  return { samples, isolation };
}

export function validateCachedBenchmarks(
  existing,
  outputPath,
  expectedCounts = { terminal: 10, relay: 10 },
) {
  if (!isRecord(existing)) throw new Error(`cached baseline in ${outputPath} is malformed`);
  const terminal = existing.rawSamples?.terminal;
  validateTerminalRuns(terminal, expectedCounts.terminal, outputPath);
  const relay = validateRelay(existing, expectedCounts.relay, outputPath);
  return {
    terminal: { runs: terminal, summary: summarizeTerminalRuns(terminal) },
    relay: {
      samples: relay.samples,
      summary: summarizeSamples(relay.samples),
      isolation: relay.isolation,
    },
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
