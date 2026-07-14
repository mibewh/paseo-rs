import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildLocalRelayArguments,
  buildTerminalBenchmarkEnvironment,
  summarizeSamples,
  validateCachedBenchmarks,
} from "./baseline-lib.mjs";

const captureScript = fileURLToPath(new URL("./capture-baseline.mjs", import.meta.url));
const baselineLibraryUrl = pathToFileURL(
  fileURLToPath(new URL("./baseline-lib.mjs", import.meta.url)),
).href;

function createCachedBenchmarkFixture() {
  const temporaryRoot = path.join(os.tmpdir(), "paseo-cached-benchmark-test");
  return {
    rawSamples: {
      terminal: Array.from({ length: 10 }, (_, index) => ({
        run: index + 1,
        artifactPath: path.join(temporaryRoot, `terminal-${index}.json`),
        port: 40_000 + index,
        paseoHome: path.join(temporaryRoot, `terminal-home-${index}`),
        levels: [
          {
            id: "L0",
            echo: { latencyMs: { p50: index + 1, p95: index + 2 } },
            pingMs: { p50: index + 3, p95: index + 4 },
            burst: {
              drainMs: index + 5,
              interFrameGapMs: { p95: index + 6 },
              snapshotFrames: index + 7,
            },
          },
        ],
      })),
      relayLatencyMs: Array.from({ length: 10 }, (_, index) => index + 1),
    },
    summaries: {
      terminal: { stale: true },
      relayLatencyMs: { stale: true },
    },
    isolation: {
      relay: {
        relayPort: 41_000,
        relayInspectorPort: 41_001,
        relayStateDirectory: path.join(temporaryRoot, "relay-state"),
        daemonPort: 41_002,
        paseoHome: path.join(temporaryRoot, "relay-daemon-home"),
        stateDirectoriesDistinct: true,
        cleaned: true,
      },
    },
  };
}

test("summarizeSamples returns median, p95, and median absolute deviation", () => {
  assert.deepEqual(summarizeSamples([1, 2, 2, 3, 9]), {
    count: 5,
    median: 2,
    p95: 9,
    mad: 1,
    min: 1,
    max: 9,
  });
});

test("summarizeSamples rejects empty and non-finite samples", () => {
  assert.throws(() => summarizeSamples([]), /at least one sample/);
  assert.throws(() => summarizeSamples([1, Number.NaN]), /finite/);
});

test("cached benchmark validation rejects unsafe isolation and values", () => {
  const cases = [
    {
      expected: /protected port/i,
      mutate: (fixture) => {
        fixture.rawSamples.terminal[0].port = 6767;
      },
    },
    {
      expected: /temporary directory/i,
      mutate: (fixture) => {
        fixture.rawSamples.terminal[0].paseoHome = "/Users/example/.paseo";
      },
    },
    {
      expected: /distinct temporary homes/i,
      mutate: (fixture) => {
        fixture.rawSamples.terminal[1].paseoHome = fixture.rawSamples.terminal[0].paseoHome;
      },
    },
    {
      expected: /finite/i,
      mutate: (fixture) => {
        fixture.rawSamples.relayLatencyMs[0] = Number.NaN;
      },
    },
    {
      expected: /finite/i,
      mutate: (fixture) => {
        fixture.rawSamples.terminal[0].levels[0].echo.latencyMs.min = Number.POSITIVE_INFINITY;
      },
    },
    {
      expected: /distinct state directories/i,
      mutate: (fixture) => {
        fixture.isolation.relay.paseoHome = fixture.isolation.relay.relayStateDirectory;
      },
    },
    {
      expected: /relay isolation/i,
      mutate: (fixture) => {
        delete fixture.isolation.relay.cleaned;
      },
    },
  ];

  for (const { expected, mutate } of cases) {
    const fixture = createCachedBenchmarkFixture();
    mutate(fixture);
    assert.throws(() => validateCachedBenchmarks(fixture, "/tmp/baseline.json"), expected);
  }
});

test("cached benchmark validation recomputes summaries from validated raw samples", () => {
  const validated = validateCachedBenchmarks(createCachedBenchmarkFixture(), "/tmp/baseline.json");

  assert.deepEqual(validated.relay.summary, {
    count: 10,
    median: 5,
    p95: 10,
    mad: 2,
    min: 1,
    max: 10,
  });
  assert.deepEqual(validated.terminal.summary.L0.echoP50Ms, {
    count: 10,
    median: 5,
    p95: 10,
    mad: 2,
    min: 1,
    max: 10,
  });
});

test("capture-baseline rejects unknown arguments with exit code 2", () => {
  const result = spawnSync(process.execPath, [captureScript, "--unknown"], {
    encoding: "utf8",
  });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown argument/i);
});

test("capture-baseline rejects a relative output path with exit code 2", () => {
  const result = spawnSync(process.execPath, [captureScript, "--output", "baseline.json"], {
    encoding: "utf8",
  });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /absolute path/i);
});

test("capture-baseline requires an output path with exit code 2", () => {
  const result = spawnSync(process.execPath, [captureScript], { encoding: "utf8" });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /--output is required/i);
});

test("waitForChildExit cancels its timeout after an early child exit", () => {
  const program = `
    import { EventEmitter } from "node:events";
    import { waitForChildExit } from ${JSON.stringify(baselineLibraryUrl)};
    const child = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    setImmediate(() => {
      child.exitCode = 0;
      child.emit("exit", 0, null);
    });
    if (!(await waitForChildExit(child, 30_000))) process.exitCode = 1;
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", program], {
    encoding: "utf8",
    timeout: 1_000,
  });

  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test("terminal benchmark environment disables relay and fixed-port inspector access", () => {
  assert.deepEqual(buildTerminalBenchmarkEnvironment({ PATH: "/usr/bin" }, "/repo"), {
    PATH: `/repo/node_modules/.bin${path.delimiter}/usr/bin`,
    PASEO_NODE_INSPECT: "0",
    PASEO_RELAY_ENABLED: "false",
  });
});

test("local relay arguments use assigned service and inspector ports", () => {
  assert.deepEqual(buildLocalRelayArguments("/wrangler", 41000, 41001, "/tmp/relay"), [
    "/wrangler",
    "dev",
    "--local",
    "--ip",
    "127.0.0.1",
    "--port",
    "41000",
    "--inspector-port",
    "41001",
    "--persist-to",
    "/tmp/relay",
    "--live-reload=false",
    "--show-interactive-dev-session=false",
    "--log-level=warn",
  ]);
});
