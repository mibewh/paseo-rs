import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildLocalRelayArguments,
  buildTerminalBenchmarkEnvironment,
  summarizeSamples,
} from "./baseline-lib.mjs";

const captureScript = fileURLToPath(new URL("./capture-baseline.mjs", import.meta.url));
const baselineLibraryUrl = pathToFileURL(
  fileURLToPath(new URL("./baseline-lib.mjs", import.meta.url)),
).href;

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
