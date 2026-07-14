import { execFile, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocket } from "ws";

import {
  buildLocalRelayArguments,
  buildTerminalBenchmarkEnvironment,
  summarizeSamples,
  waitForChildExit,
} from "./baseline-lib.mjs";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "../..");
const serverDirectory = path.join(repositoryRoot, "packages/server");
const terminalBenchmarkPath = path.join(repositoryRoot, "scripts/benchmark-terminal-latency.ts");
const supervisorEntrypoint = path.join(serverDirectory, "scripts/supervisor-entrypoint.ts");
const tsxBin = path.join(repositoryRoot, "node_modules/.bin/tsx");
const wranglerCliPath = require.resolve("wrangler/bin/wrangler.js");
const outputEncoding = "utf8";

const terminalRunCount = 10;
const relaySampleCount = 10;
const coldStartCount = 20;
const resourceSampleCount = 60;
const readinessTimeoutMs = 30_000;
const processStopTimeoutMs = 10_000;

class UsageError extends Error {}

function parseArguments(argv) {
  const args = [...argv];
  let output = null;
  let skipExistingBenchmarks = false;

  while (args.length > 0) {
    const argument = args.shift();
    if (argument === "--output") {
      if (output !== null) throw new UsageError("--output may only be specified once");
      output = args.shift() ?? null;
      continue;
    }
    if (argument === "--skip-existing-benchmarks") {
      if (skipExistingBenchmarks) {
        throw new UsageError("--skip-existing-benchmarks may only be specified once");
      }
      skipExistingBenchmarks = true;
      continue;
    }
    throw new UsageError(`unknown argument: ${argument}`);
  }

  if (output === null) throw new UsageError("--output is required");
  if (!path.isAbsolute(output)) throw new UsageError("--output must be an absolute path");

  return { output, skipExistingBenchmarks };
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

function collectOutput(child) {
  const stdout = [];
  const stderr = [];
  child.stdout?.setEncoding(outputEncoding);
  child.stderr?.setEncoding(outputEncoding);
  child.stdout?.on("data", (chunk) => stdout.push(chunk));
  child.stderr?.on("data", (chunk) => stderr.push(chunk));
  return { stdout, stderr };
}

function outputTail(chunks, maximumLines = 80) {
  return chunks.join("").split("\n").slice(-maximumLines).join("\n");
}

async function stopChild(child) {
  if (hasExited(child)) return;
  child.kill("SIGTERM");
  if (await waitForChildExit(child, processStopTimeoutMs)) return;
  child.kill("SIGKILL");
  if (!(await waitForChildExit(child, 2_000))) {
    throw new Error(`spawned child ${child.pid ?? "unknown"} did not exit`);
  }
}

async function getOsAssignedPort(excludedPorts = new Set()) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const port = await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          server.close(() => reject(new Error("failed to acquire an OS-assigned port")));
          return;
        }
        server.close(() => resolve(address.port));
      });
    });
    if (port !== 6767 && !excludedPorts.has(port)) return port;
  }
  throw new Error("operating system repeatedly assigned the protected daemon port");
}

async function waitForHealth(port, child, output, timeoutMs = readinessTimeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (hasExited(child)) {
      throw new Error(
        `daemon exited before readiness (code=${child.exitCode}, signal=${child.signalCode})\n${outputTail(output.stderr)}`,
      );
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (response.ok) return;
      lastError = new Error(`health endpoint returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(100);
  }
  throw new Error(
    `daemon did not become ready on its isolated port within ${timeoutMs}ms: ${String(lastError)}\n${outputTail(output.stderr)}`,
  );
}

function startDaemon({ paseoHome, port, relayPort = null, serverId }) {
  const relayEnabled = relayPort !== null;
  const args = ["--import", "tsx", supervisorEntrypoint, "--dev"];
  if (!relayEnabled) args.push("--no-relay");

  const child = spawn(process.execPath, args, {
    cwd: serverDirectory,
    env: {
      ...process.env,
      OPENAI_API_KEY: "",
      PASEO_DICTATION_ENABLED: "0",
      PASEO_HOME: paseoHome,
      PASEO_LISTEN: `127.0.0.1:${port}`,
      PASEO_LOG_FORMAT: "json",
      PASEO_NODE_ENV: "development",
      PASEO_NODE_INSPECT: "0",
      PASEO_RELAY_ENABLED: relayEnabled ? "true" : "false",
      PASEO_RELAY_ENDPOINT: relayEnabled ? `127.0.0.1:${relayPort}` : "",
      PASEO_RELAY_PUBLIC_ENDPOINT: relayEnabled ? `127.0.0.1:${relayPort}` : "",
      PASEO_RELAY_PUBLIC_USE_TLS: "false",
      PASEO_RELAY_USE_TLS: "false",
      PASEO_SERVER_ID: serverId,
      PASEO_VOICE_MODE_ENABLED: "0",
      NODE_ENV: "development",
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: false,
  });
  return { child, output: collectOutput(child) };
}

async function runTerminalBenchmark(run) {
  console.log(`[terminal ${run}/${terminalRunCount}] starting isolated benchmark`);
  const child = spawn(tsxBin, [terminalBenchmarkPath], {
    cwd: repositoryRoot,
    env: buildTerminalBenchmarkEnvironment(process.env, repositoryRoot),
    stdio: ["ignore", "pipe", "pipe"],
    detached: false,
  });
  const output = collectOutput(child);
  const exited = await waitForChildExit(child, 5 * 60_000);
  if (!exited) {
    await stopChild(child);
    throw new Error(`terminal benchmark ${run} exceeded five minutes`);
  }
  if (child.exitCode !== 0) {
    throw new Error(
      `terminal benchmark ${run} failed with code ${child.exitCode}\nstdout:\n${outputTail(output.stdout)}\nstderr:\n${outputTail(output.stderr)}`,
    );
  }

  const stdout = output.stdout.join("");
  const match = stdout.match(/^Wrote results to (.+)$/m);
  if (!match) throw new Error(`terminal benchmark ${run} did not report its artifact path`);
  const artifactPath = match[1].trim();
  const artifact = JSON.parse(await readFile(artifactPath, outputEncoding));
  if (artifact.port === 6767) throw new Error("terminal benchmark used the protected daemon port");
  if (typeof artifact.paseoHome !== "string" || !path.isAbsolute(artifact.paseoHome)) {
    throw new Error(`terminal benchmark ${run} did not report an isolated absolute PASEO_HOME`);
  }
  console.log(`[terminal ${run}/${terminalRunCount}] complete`);
  return {
    run,
    artifactPath,
    port: artifact.port,
    paseoHome: artifact.paseoHome,
    levels: artifact.levels,
  };
}

function summarizeTerminalRuns(runs) {
  const summaries = {};
  const levelIds = runs[0]?.levels?.map((level) => level.id) ?? [];
  for (const levelId of levelIds) {
    const entries = runs.map((run) => run.levels.find((level) => level.id === levelId));
    if (entries.some((entry) => !entry)) {
      throw new Error(`terminal benchmark level ${levelId} was missing from one or more runs`);
    }
    summaries[levelId] = {
      echoP50Ms: summarizeSamples(entries.map((entry) => entry.echo.latencyMs.p50)),
      echoP95Ms: summarizeSamples(entries.map((entry) => entry.echo.latencyMs.p95)),
      pingP50Ms: summarizeSamples(entries.map((entry) => entry.pingMs.p50)),
      pingP95Ms: summarizeSamples(entries.map((entry) => entry.pingMs.p95)),
      burstDrainMs: summarizeSamples(entries.map((entry) => entry.burst.drainMs)),
      burstGapP95Ms: summarizeSamples(entries.map((entry) => entry.burst.interFrameGapMs.p95)),
      snapshotFrames: summarizeSamples(entries.map((entry) => entry.burst.snapshotFrames)),
    };
  }
  return summaries;
}

async function captureTerminalBenchmarks() {
  const runs = [];
  for (let run = 1; run <= terminalRunCount; run += 1) {
    runs.push(await runTerminalBenchmark(run));
  }
  const homes = runs.map((run) => run.paseoHome);
  if (new Set(homes).size !== terminalRunCount) {
    throw new Error("terminal benchmark runs did not use distinct temporary homes");
  }
  return { runs, summary: summarizeTerminalRuns(runs) };
}

function startRelay(relayPort, inspectorPort, relayStateDirectory) {
  const child = spawn(
    process.execPath,
    buildLocalRelayArguments(wranglerCliPath, relayPort, inspectorPort, relayStateDirectory),
    {
      cwd: path.join(repositoryRoot, "packages/relay"),
      env: {
        ...process.env,
        CLOUDFLARE_API_TOKEN: "",
        HOME: relayStateDirectory,
        WRANGLER_SEND_METRICS: "false",
        XDG_CONFIG_HOME: relayStateDirectory,
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: false,
    },
  );
  return { child, output: collectOutput(child) };
}

async function waitForRelay(relayPort, relay, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hasExited(relay.child)) {
      throw new Error(
        `local relay exited before readiness (code=${relay.child.exitCode})\n${outputTail(relay.output.stderr)}`,
      );
    }
    const serverId = `probe_${Date.now().toString(36)}`;
    const ready = await new Promise((resolve) => {
      const socket = new WebSocket(
        `ws://127.0.0.1:${relayPort}/ws?serverId=${serverId}&role=server&v=2`,
      );
      let pendingResolve = resolve;
      const settle = (value) => {
        if (!pendingResolve) return;
        const finish = pendingResolve;
        pendingResolve = null;
        clearTimeout(timer);
        socket.terminate();
        finish(value);
      };
      const timer = setTimeout(() => settle(false), 2_000);
      socket.once("open", () => settle(true));
      socket.once("error", () => settle(false));
    });
    if (ready) return;
    await sleep(250);
  }
  throw new Error(`local relay did not become ready within ${timeoutMs}ms`);
}

async function readJsonWhenPresent(filePath, child, output, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hasExited(child)) {
      throw new Error(`daemon exited while waiting for ${filePath}\n${outputTail(output.stderr)}`);
    }
    try {
      return JSON.parse(await readFile(filePath, outputEncoding));
    } catch {
      await sleep(100);
    }
  }
  throw new Error(`timed out waiting for ${filePath}`);
}

async function connectRelayClient(relayPort, serverId, daemonPublicKeyB64) {
  const moduleUrl = pathToFileURL(
    path.join(repositoryRoot, "packages/client/dist/daemon-client.js"),
  ).href;
  const { DaemonClient } = await import(moduleUrl);
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${relayPort}/ws?serverId=${encodeURIComponent(serverId)}&role=client&v=2`,
    clientId: `rust-baseline-${Date.now().toString(36)}`,
    clientType: "cli",
    appVersion: "rust-migration-baseline",
    e2ee: { enabled: true, daemonPublicKeyB64 },
    webSocketFactory: (url, options) => new WebSocket(url, { headers: options?.headers }),
  });
  await client.connect();
  return client;
}

async function captureRelayLatency() {
  const relayPort = await getOsAssignedPort();
  const relayInspectorPort = await getOsAssignedPort(new Set([relayPort]));
  const daemonPort = await getOsAssignedPort(new Set([relayPort, relayInspectorPort]));
  const relayStateDirectory = await mkdtemp(path.join(os.tmpdir(), "paseo-rust-relay-"));
  const paseoHome = await mkdtemp(path.join(os.tmpdir(), "paseo-rust-relay-daemon-"));
  if (path.resolve(relayStateDirectory) === path.resolve(paseoHome)) {
    throw new Error("relay and daemon state directories must be distinct");
  }

  const relay = startRelay(relayPort, relayInspectorPort, relayStateDirectory);
  let daemon = null;
  let client = null;
  try {
    console.log("[relay] starting isolated local relay and daemon");
    await waitForRelay(relayPort, relay);
    daemon = startDaemon({
      paseoHome,
      port: daemonPort,
      relayPort,
      serverId: `srv_rust_baseline_${Date.now().toString(36)}`,
    });
    await waitForHealth(daemonPort, daemon.child, daemon.output);
    const keypair = await readJsonWhenPresent(
      path.join(paseoHome, "daemon-keypair.json"),
      daemon.child,
      daemon.output,
    );
    const serverId = (await readFile(path.join(paseoHome, "server-id"), outputEncoding)).trim();
    client = await connectRelayClient(relayPort, serverId, keypair.publicKeyB64);
    for (let warmup = 0; warmup < 3; warmup += 1) {
      await client.ping({ timeoutMs: 10_000 });
    }
    const samples = [];
    for (let sample = 1; sample <= relaySampleCount; sample += 1) {
      const result = await client.ping({ timeoutMs: 10_000 });
      samples.push(result.rttMs);
      console.log(`[relay ${sample}/${relaySampleCount}] ${result.rttMs}ms`);
      await sleep(100);
    }
    return {
      samples,
      summary: summarizeSamples(samples),
      isolation: {
        relayPort,
        relayInspectorPort,
        relayStateDirectory,
        daemonPort,
        paseoHome,
        stateDirectoriesDistinct: true,
        cleaned: true,
      },
    };
  } finally {
    if (client) await client.close().catch(() => undefined);
    if (daemon) await stopChild(daemon.child);
    await stopChild(relay.child);
    await rm(paseoHome, { recursive: true, force: true });
    await rm(relayStateDirectory, { recursive: true, force: true });
  }
}

async function measureColdStart(sample) {
  const port = await getOsAssignedPort();
  const paseoHome = await mkdtemp(path.join(os.tmpdir(), "paseo-rust-cold-start-"));
  const startedAt = performance.now();
  const daemon = startDaemon({
    paseoHome,
    port,
    serverId: `srv_rust_cold_${sample}_${Date.now().toString(36)}`,
  });
  try {
    await waitForHealth(port, daemon.child, daemon.output);
    return {
      sample,
      milliseconds: performance.now() - startedAt,
      port,
      paseoHome,
      cleaned: true,
    };
  } finally {
    await stopChild(daemon.child);
    await rm(paseoHome, { recursive: true, force: true });
  }
}

async function captureColdStarts() {
  const samples = [];
  for (let sample = 1; sample <= coldStartCount; sample += 1) {
    const result = await measureColdStart(sample);
    samples.push(result);
    console.log(`[cold-start ${sample}/${coldStartCount}] ${result.milliseconds.toFixed(2)}ms`);
  }
  const homes = samples.map((sample) => sample.paseoHome);
  if (new Set(homes).size !== coldStartCount) {
    throw new Error("cold-start runs did not use distinct temporary homes");
  }
  return {
    samples,
    summary: summarizeSamples(samples.map((sample) => sample.milliseconds)),
  };
}

async function sampleProcessTree(rootPid) {
  const { stdout } = await execFileAsync("ps", ["-axo", "pid=,ppid=,rss=,%cpu="]);
  const rows = stdout
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter(([pid, ppid, rssKb, cpuPercent]) =>
      [pid, ppid, rssKb, cpuPercent].every(Number.isFinite),
    )
    .map(([pid, ppid, rssKb, cpuPercent]) => ({ pid, ppid, rssKb, cpuPercent }));
  const pids = new Set([rootPid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (pids.has(row.ppid) && !pids.has(row.pid)) {
        pids.add(row.pid);
        changed = true;
      }
    }
  }
  const selected = rows.filter((row) => pids.has(row.pid));
  if (selected.length === 0) throw new Error(`spawned daemon process tree ${rootPid} disappeared`);
  return {
    rssMb: selected.reduce((sum, row) => sum + row.rssKb, 0) / 1024,
    cpuPercent: selected.reduce((sum, row) => sum + row.cpuPercent, 0),
    processCount: selected.length,
  };
}

async function captureResourceSamples() {
  const port = await getOsAssignedPort();
  const paseoHome = await mkdtemp(path.join(os.tmpdir(), "paseo-rust-resource-"));
  const daemon = startDaemon({
    paseoHome,
    port,
    serverId: `srv_rust_resource_${Date.now().toString(36)}`,
  });
  try {
    console.log("[resources] starting 60-second isolated daemon sample");
    await waitForHealth(port, daemon.child, daemon.output);
    const samples = [];
    const readyAt = performance.now();
    for (let sample = 1; sample <= resourceSampleCount; sample += 1) {
      const waitUntil = readyAt + sample * 1_000;
      await sleep(Math.max(0, waitUntil - performance.now()));
      if (hasExited(daemon.child)) {
        throw new Error(`resource daemon exited during sample ${sample}`);
      }
      const measurement = await sampleProcessTree(daemon.child.pid);
      samples.push({ sample, ...measurement });
      if (sample === 1 || sample % 10 === 0 || sample === resourceSampleCount) {
        console.log(
          `[resources ${sample}/${resourceSampleCount}] rss=${measurement.rssMb.toFixed(2)}MB cpu=${measurement.cpuPercent.toFixed(1)}%`,
        );
      }
    }
    return {
      samples,
      summaries: {
        rssMb: summarizeSamples(samples.map((sample) => sample.rssMb)),
        cpuPercent: summarizeSamples(samples.map((sample) => sample.cpuPercent)),
        processCount: summarizeSamples(samples.map((sample) => sample.processCount)),
        wakeups: {
          available: false,
          reason:
            "No validated unprivileged per-process wakeup counter is available in this baseline environment.",
          laterGate:
            "Collect only after an unprivileged counter is validated or privileged sampling is separately approved.",
        },
      },
      isolation: { port, paseoHome, cleaned: true },
    };
  } finally {
    await stopChild(daemon.child);
    await rm(paseoHome, { recursive: true, force: true });
  }
}

async function loadExistingBenchmarks(outputPath) {
  const existing = JSON.parse(await readFile(outputPath, outputEncoding));
  const terminal = existing.rawSamples?.terminal;
  const relayLatencyMs = existing.rawSamples?.relayLatencyMs;
  if (!Array.isArray(terminal) || terminal.length !== terminalRunCount) {
    throw new Error(
      `--skip-existing-benchmarks requires ${terminalRunCount} terminal samples in ${outputPath}`,
    );
  }
  if (!Array.isArray(relayLatencyMs) || relayLatencyMs.length !== relaySampleCount) {
    throw new Error(
      `--skip-existing-benchmarks requires ${relaySampleCount} relay samples in ${outputPath}`,
    );
  }
  return {
    terminal: { runs: terminal, summary: existing.summaries.terminal },
    relay: {
      samples: relayLatencyMs,
      summary: existing.summaries.relayLatencyMs,
      isolation: existing.isolation.relay,
    },
  };
}

async function captureMetadata() {
  const [{ stdout: sha }, { stdout: status }] = await Promise.all([
    execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot }),
    execFileAsync("git", ["status", "--porcelain"], { cwd: repositoryRoot }),
  ]);
  return {
    gitSha: sha.trim(),
    dirty: status.trim().length > 0,
    gitStatusPorcelain: status.trim().split("\n").filter(Boolean),
    nodeVersion: process.version,
    os: `${os.type()} ${os.release()}`,
    architecture: os.arch(),
    cpuModel: os.cpus()[0]?.model ?? "unknown",
    totalMemoryBytes: os.totalmem(),
  };
}

async function main(options) {
  const capturedAt = new Date().toISOString();
  const metadata = await captureMetadata();
  const benchmarks = options.skipExistingBenchmarks
    ? await loadExistingBenchmarks(options.output)
    : {
        terminal: await captureTerminalBenchmarks(),
        relay: await captureRelayLatency(),
      };
  const coldStarts = await captureColdStarts();
  const resources = await captureResourceSamples();

  const baseline = {
    schemaVersion: 1,
    kind: "paseo-rust-migration-node-electron-baseline",
    capturedAt,
    completedAt: new Date().toISOString(),
    metadata,
    isolation: {
      policy: "Every spawned daemon and relay used temporary state and OS-assigned local ports.",
      productionStateAccess: "none",
      externalNetworkAccess: "none",
      terminalBenchmarkHomesDistinct:
        new Set(benchmarks.terminal.runs.map((run) => run.paseoHome)).size === terminalRunCount,
      relay: benchmarks.relay.isolation,
      coldStartHomes: coldStarts.samples.map((sample) => sample.paseoHome),
      resourceDaemon: resources.isolation,
    },
    rawSamples: {
      terminal: benchmarks.terminal.runs,
      relayLatencyMs: benchmarks.relay.samples,
      coldStartMs: coldStarts.samples.map((sample) => sample.milliseconds),
      coldStarts: coldStarts.samples,
      resources: resources.samples,
    },
    summaries: {
      terminal: benchmarks.terminal.summary,
      relayLatencyMs: benchmarks.relay.summary,
      coldStartMs: coldStarts.summary,
      resources: resources.summaries,
    },
    sampleCounts: {
      terminal: benchmarks.terminal.runs.length,
      relay: benchmarks.relay.samples.length,
      coldStart: coldStarts.samples.length,
      resources: resources.samples.length,
      wakeups: 0,
    },
  };

  await mkdir(path.dirname(options.output), { recursive: true });
  await writeFile(options.output, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`Wrote baseline to ${options.output}`);
}

let options;
try {
  options = parseArguments(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = error instanceof UsageError ? 2 : 1;
}

if (options) {
  main(options).catch((error) => {
    console.error(error instanceof Error ? error.stack : String(error));
    process.exitCode = 1;
  });
}
