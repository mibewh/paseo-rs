# Paseo Rust Phase 0 Feasibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce reproducible evidence that Paseo's protocol, terminal, relay crypto, provider transports, portable client core, Tauri host, and upstream-sync model can support a staged Rust migration before any production cutover.

**Architecture:** Add the permanent Rust workspace boundaries but implement only proof-sized vertical slices. The TypeScript implementation remains authoritative and shipping throughout this phase. Every proof consumes real repository contracts or captured fixtures, and Phase 0 ends with an explicit GO/NO_GO evidence report.

**Tech Stack:** Rust 1.97.0, Cargo, Tokio, Serde, Typify 0.7, portable-pty 0.9, vt100 0.16 and tattoy-wezterm-term 0.1.0-fork.5 candidates, RustCrypto crypto_box, Tauri 2, Zod 4 JSON Schema, Node test runner, existing Vitest and benchmark scripts.

## Global Constraints

- Read `docs/architecture.md`, `docs/data-model.md`, `docs/protocol-validation.md`, `docs/terminal-performance.md`, `docs/testing.md`, `docs/providers.md`, `docs/development.md`, and the master program plan before editing.
- Never restart or contact the production daemon on port `6767`; use `PASEO_LISTEN=127.0.0.1:0` or an OS-assigned test port and a temporary `PASEO_HOME`.
- Phase 0 code is not a product feature and must not change the default daemon, CLI, desktop build, mobile runtime, persistence writer, or release workflow.
- Pin Rust to `1.97.0`; commit `Cargo.lock`; use Rust 2024 edition; forbid unreviewed git dependencies.
- Do not hand-edit generated Rust wire source or generated JSON Schema.
- Do not reduce or normalize accepted protocol input inside Zod/Serde declarations; normalization is explicit after validation.
- Node and Rust may read the same copied fixture but may never write the same live state directory.
- Run only focused tests locally. Run repository-wide Rust and cross-platform matrices in CI.
- Each task ends with a commit and a reviewer checkpoint. A failed selection gate stops the phase; the executor does not choose an unlisted alternative.

---

### Task 1: Record the Authoritative Inventory and Node/Electron Baseline

**Files:**

- Create: `docs/rust-migration/status.md`
- Create: `docs/rust-migration/inventory.md`
- Create: `scripts/rust-migration/baseline-lib.mjs`
- Create: `scripts/rust-migration/baseline-lib.test.mjs`
- Create: `scripts/rust-migration/capture-baseline.mjs`
- Modify: `.gitignore`

**Interfaces:**

- Consumes: existing `scripts/benchmark-terminal-latency.ts`, `scripts/measure-relay-latency.ts`, package manifests, and source paths listed in the master plan.
- Produces: `/tmp/paseo-rust-migration/phase-0/node-baseline.json` and committed inventory/status documents. Later Task 9 converts the raw baseline into accepted budgets.

- [ ] **Step 1: Write the baseline aggregation test**

Create `scripts/rust-migration/baseline-lib.test.mjs` with deterministic samples and exact assertions:

```js
import assert from "node:assert/strict";
import test from "node:test";
import { summarizeSamples } from "./baseline-lib.mjs";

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
```

- [ ] **Step 2: Run the test and confirm the missing module failure**

Run:

```bash
node --test scripts/rust-migration/baseline-lib.test.mjs
```

Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `baseline-lib.mjs`.

- [ ] **Step 3: Implement deterministic statistics**

Create `scripts/rust-migration/baseline-lib.mjs`:

```js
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
```

Implement `capture-baseline.mjs` as a coordinator that:

1. Creates `/tmp/paseo-rust-migration/phase-0`.
2. Records the full Git SHA, dirty status, `node --version`, OS, architecture, CPU model, and total memory.
3. Executes the existing terminal benchmark ten times with a distinct temporary home each run.
4. Executes the relay latency measurement ten times.
5. Measures twenty cold starts of an isolated Node daemon by waiting for its liveness endpoint, then terminates only the child it spawned.
6. Samples isolated daemon RSS, CPU, and wakeups once per second for sixty seconds after readiness.
7. Writes one JSON object with raw samples and `summarizeSamples` summaries.

The script must accept only `--output <absolute-path>` and `--skip-existing-benchmarks`; unknown arguments exit `2`.

- [ ] **Step 4: Document inventory and status**

Write `inventory.md` with a table for protocol, client, relay, daemon, terminal, providers, CLI, desktop host, embedded browser, mobile app, persistence, build/release, and upstream sync. Each row records current authoritative package, principal source paths, state owner, native dependency, Rust target crate, phase, and known parity risk.

Initialize `status.md` exactly as:

```markdown
# Rust Migration Status

- Program state: `PHASE_0_AUTHORIZED`
- Current phase: `0 - feasibility`
- Accepted evidence: `none`
- Shipping daemon: `Node`
- Shipping desktop: `Electron`
- Next authorized plan: `2026-07-14-paseo-rust-phase-0-feasibility.md`
- Blocking sync conflicts: `none`
```

Add `/tmp/paseo-rust-migration/` documentation to `.gitignore` only if a repository-relative raw artifact directory is introduced; do not ignore `docs/rust-migration/evidence/`.

- [ ] **Step 5: Verify and commit**

Run:

```bash
node --test scripts/rust-migration/baseline-lib.test.mjs
node scripts/rust-migration/capture-baseline.mjs --output /tmp/paseo-rust-migration/phase-0/node-baseline.json
npm run format:files -- docs/rust-migration/status.md docs/rust-migration/inventory.md scripts/rust-migration/baseline-lib.mjs scripts/rust-migration/baseline-lib.test.mjs scripts/rust-migration/capture-baseline.mjs .gitignore
npm run lint -- scripts/rust-migration/baseline-lib.mjs scripts/rust-migration/baseline-lib.test.mjs scripts/rust-migration/capture-baseline.mjs
```

Expected: tests PASS; baseline JSON exists, names no port `6767`, and contains ten terminal/relay samples plus twenty cold-start samples.

Commit:

```bash
git add .gitignore docs/rust-migration scripts/rust-migration
git commit -m "docs: inventory Rust migration baseline"
```

### Task 2: Bootstrap the Permanent Rust Workspace and CI Guardrails

**Files:**

- Create: `rust-toolchain.toml`
- Create: `Cargo.toml`
- Create: `Cargo.lock`
- Create: `rustfmt.toml`
- Create: `deny.toml`
- Create: `crates/paseo-wire/Cargo.toml`
- Create: `crates/paseo-wire/src/lib.rs`
- Create: `crates/paseo-core/Cargo.toml`
- Create: `crates/paseo-core/src/lib.rs`
- Create: `crates/paseo-storage/Cargo.toml`
- Create: `crates/paseo-storage/src/lib.rs`
- Create: `crates/paseo-terminal/Cargo.toml`
- Create: `crates/paseo-terminal/src/lib.rs`
- Create: `crates/paseo-providers/Cargo.toml`
- Create: `crates/paseo-providers/src/lib.rs`
- Create: `crates/paseo-client-core/Cargo.toml`
- Create: `crates/paseo-client-core/src/lib.rs`
- Create: `crates/paseo-daemon/Cargo.toml`
- Create: `crates/paseo-daemon/src/main.rs`
- Create: `crates/paseo-cli/Cargo.toml`
- Create: `crates/paseo-cli/src/main.rs`
- Create: `crates/paseo-test-support/Cargo.toml`
- Create: `crates/paseo-test-support/src/lib.rs`
- Modify: `package.json`
- Modify: `.github/workflows/ci.yml`

**Interfaces:**

- Consumes: Rust 1.97.0 installed through rustup.
- Produces: the stable crate graph named in the master plan and root npm/CI commands used by every later plan.

- [ ] **Step 1: Install and pin the toolchain**

Run:

```bash
rustup toolchain install 1.97.0 --profile minimal --component clippy,rustfmt
rustup target add aarch64-apple-ios aarch64-linux-android --toolchain 1.97.0
```

Create `rust-toolchain.toml`:

```toml
[toolchain]
channel = "1.97.0"
profile = "minimal"
components = ["clippy", "rustfmt"]
targets = ["aarch64-apple-ios", "aarch64-linux-android"]
```

Expected: `rustc --version` begins `rustc 1.97.0`.

- [ ] **Step 2: Define the workspace and layering**

Create a root Cargo workspace with resolver `2`, Rust edition `2024`, `rust-version = "1.97"`, the crate members above, and shared dependency declarations. Initial libraries export only:

```rust
#![forbid(unsafe_code)]

pub const RUST_MIGRATION_API_VERSION: u32 = 1;
```

Initial binaries print their package name and version only when passed `--version`; otherwise they exit with a message that Phase 0 has no production entrypoint.

Set release profile `lto = "thin"`, `codegen-units = 1`, and `strip = "symbols"`. Do not enable these settings for dev/test.

- [ ] **Step 3: Add repository commands**

Add these scripts to root `package.json` without replacing existing TypeScript commands:

```json
{
  "rust:check": "cargo check --workspace --all-targets",
  "rust:test": "cargo test --workspace",
  "rust:lint": "cargo clippy --workspace --all-targets --all-features -- -D warnings",
  "rust:format": "cargo fmt --all",
  "rust:format:check": "cargo fmt --all --check",
  "rust:deny": "cargo deny check"
}
```

Document that local agents run package-focused Cargo commands; `rust:test` is for CI or an explicitly authorized broad run.

- [ ] **Step 4: Configure formatting, policy, and CI**

Set `rustfmt.toml` to edition 2024, Unix newlines, and default stable formatting. Configure `deny.toml` to deny known vulnerabilities, unmaintained/yanked crates, unknown registries and Git sources, and licenses outside the repository-approved permissive/copyleft set after verifying compatibility with Paseo's license.

Add a `rust-checks` CI job on macOS and Ubuntu that installs Rust 1.97.0, restores Cargo caches, and runs:

```bash
npm run rust:format:check
cargo check --workspace --all-targets
npm run rust:lint
cargo test --workspace
cargo deny check
```

Do not add Rust work to existing Node jobs.

- [ ] **Step 5: Verify crate layering and commit**

Run focused initial checks:

```bash
npm run rust:format:check
cargo check --workspace --all-targets
npm run rust:lint
cargo test -p paseo-wire
npm run typecheck
npm run lint
```

Expected: PASS with no Rust warnings and no Node regressions.

Commit:

```bash
git add Cargo.toml Cargo.lock rust-toolchain.toml rustfmt.toml deny.toml crates package.json .github/workflows/ci.yml
git commit -m "build: bootstrap Rust workspace"
```

### Task 3: Enforce the Conservative Dependency Policy

**Files:**

- Create: `docs/rust-migration/dependencies.md`
- Create: `docs/rust-migration/dependencies.json`
- Create: `scripts/rust-migration/check-dependencies.mjs`
- Create: `scripts/rust-migration/check-dependencies.test.mjs`
- Modify: `deny.toml`

**Interfaces:**

- Consumes: `cargo metadata --format-version 1 --locked`.
- Produces: a machine-readable allowlist and a checker that blocks unapproved sources, target leakage, and dependency drift.

- [ ] **Step 1: Write dependency-policy tests**

Test these exact cases with in-memory metadata fixtures:

- Registry dependency in the allowlist passes.
- Git dependency fails with `UNAPPROVED_GIT_SOURCE`.
- Portable-core dependency marked `desktop-only` fails with `PORTABLE_TARGET_LEAK`.
- Crate absent from the allowlist fails with `UNREVIEWED_CRATE`.
- Version outside the recorded major/minor requirement fails with `VERSION_POLICY_MISMATCH`.

Run:

```bash
node --test scripts/rust-migration/check-dependencies.test.mjs
```

Expected: FAIL because the checker does not exist.

- [ ] **Step 2: Define the dependency record**

`dependencies.json` uses this schema:

```json
{
  "policyVersion": 1,
  "rustVersion": "1.97.0",
  "crates": {
    "serde": {
      "requirement": "1",
      "scope": ["portable", "desktop"],
      "source": "crates.io",
      "licenseDecision": "approved",
      "exitPath": "manual protocol structs"
    }
  }
}
```

Record every direct dependency. The initial candidate list must include Tokio, tokio-util, bytes, Serde, serde_json, thiserror, anyhow for binaries only, tracing, tracing-subscriber, Axum, Tower, tower-http, tokio-tungstenite, Reqwest, Clap, UUID, time, tempfile, async-trait, Typify, prettyplease, syn, quote, portable-pty, vt100, tattoy-wezterm-term, crypto_box, the official ACP Rust SDK, rmcp, notify, proptest, insta, Criterion, assert_cmd, and Tauri 2 official plugins used by Task 8.

For every entry, `dependencies.md` records purpose, owner crate, maintenance/release evidence, license, MSRV, unsafe/native code, mobile target support, binary-size risk, chosen adapter, and exit path. Mark terminal candidates `candidate`, not `approved`, until Task 5.

- [ ] **Step 3: Implement the checker**

`check-dependencies.mjs` reads JSON from stdin or executes Cargo metadata, compares only direct normal/build dependencies declared by workspace packages, emits sorted diagnostics, and exits `1` on any policy error. Development-only test crates are still reviewed but may be scoped `test-only`.

It also asserts:

- `paseo-wire`, `paseo-core`, and `paseo-client-core` use only dependencies scoped `portable`.
- Cargo metadata contains no `source` beginning `git+`.
- `Cargo.lock` exists and matches metadata generated with `--locked`.

- [ ] **Step 4: Verify policy against the workspace**

Run:

```bash
node --test scripts/rust-migration/check-dependencies.test.mjs
node scripts/rust-migration/check-dependencies.mjs
cargo deny check
```

Expected: PASS, with zero git dependencies and zero unreviewed direct crates.

- [ ] **Step 5: Format and commit**

Run:

```bash
npm run format:files -- docs/rust-migration/dependencies.md docs/rust-migration/dependencies.json scripts/rust-migration/check-dependencies.mjs scripts/rust-migration/check-dependencies.test.mjs deny.toml
npm run lint -- scripts/rust-migration/check-dependencies.mjs scripts/rust-migration/check-dependencies.test.mjs
```

Commit:

```bash
git add docs/rust-migration/dependencies.md docs/rust-migration/dependencies.json scripts/rust-migration deny.toml Cargo.toml Cargo.lock
git commit -m "build: enforce Rust dependency policy"
```

### Task 4: Prove Zod-to-Rust Wire Generation

**Files:**

- Create: `packages/protocol/scripts/generate-json-schema.mjs`
- Create: `packages/protocol/scripts/generate-json-schema.test.mjs`
- Create: `packages/protocol/generated/json-schema/ws-inbound.json`
- Create: `packages/protocol/generated/json-schema/ws-outbound.json`
- Create: `packages/protocol/generated/json-schema/manifest.json`
- Create: `crates/paseo-wire-codegen/Cargo.toml`
- Create: `crates/paseo-wire-codegen/src/main.rs`
- Create: `crates/paseo-wire/src/generated.rs`
- Create: `crates/paseo-wire/src/normalize.rs`
- Create: `crates/paseo-wire/tests/schema_fixtures.rs`
- Create: `fixtures/rust-migration/protocol/README.md`
- Create: `fixtures/rust-migration/protocol/ws-inbound.jsonl`
- Create: `fixtures/rust-migration/protocol/ws-outbound.jsonl`
- Modify: `packages/protocol/package.json`
- Modify: `Cargo.toml`

**Interfaces:**

- Consumes: `WSInboundMessageSchema` and `WSOutboundMessageSchema` from `packages/protocol/src/messages.ts`.
- Produces: deterministic schemas, committed generated Serde types, and shared valid/invalid fixture corpora.

- [ ] **Step 1: Write schema-export determinism tests**

The Node test imports the exporter and asserts:

1. Two exports have identical SHA-256 hashes.
2. Root schemas use JSON Schema draft 2020-12.
3. Every discriminated message branch retains its literal `type` value.
4. `additionalProperties` reflects Zod passthrough/strict behavior.
5. Primitive leaf defaults are preserved, while no array/container schema gains a default.
6. The manifest records source file hashes and generator version.

Run:

```bash
node --test packages/protocol/scripts/generate-json-schema.test.mjs
```

Expected: FAIL because the exporter is absent.

- [ ] **Step 2: Implement and run the Zod exporter**

Use Zod 4's JSON Schema support from the already installed protocol dependency. The script writes to a temporary directory, sorts object keys recursively, appends one newline, compares content, and atomically replaces changed generated files.

Add protocol scripts:

```json
{
  "generate:json-schema": "node scripts/generate-json-schema.mjs",
  "check:json-schema": "node scripts/generate-json-schema.mjs --check"
}
```

Run the exporter and its test. Expected: PASS and three deterministic generated files.

- [ ] **Step 3: Write the Rust generator compile test**

Create a failing integration test that imports generated `WSInboundMessage` and `WSOutboundMessage`, parses the first fixture of each kind, round-trips it through `serde_json::Value`, and asserts the literal `type` and nested session tag are unchanged.

Run:

```bash
cargo test -p paseo-wire --test schema_fixtures
```

Expected: FAIL because generated Rust types do not exist.

- [ ] **Step 4: Implement deterministic Typify generation**

The `paseo-wire-codegen` binary accepts:

```text
--inbound <path> --outbound <path> --output <path> [--check]
```

It uses Typify's programmatic API, adds Serde derives, formats through `prettyplease`, prefixes this header, and writes atomically:

```rust
// @generated by paseo-wire-codegen. DO NOT EDIT.
// Sources: packages/protocol/generated/json-schema/ws-inbound.json,
//          packages/protocol/generated/json-schema/ws-outbound.json
```

If Typify cannot represent a schema, print the JSON pointer and error and stop Phase 0. Do not hand-author a substitute generator in this task.

- [ ] **Step 5: Build the compatibility corpus**

Populate JSONL fixtures from existing protocol tests, including hello, ping/pong, server info, workspace list/update, create agent, agent timeline, permission, terminal list/create/restore, schedule, loop, chat, browser automation, unknown passthrough fields, omitted optional fields, and intentionally invalid messages. Each line has:

```json
{
  "name": "server-info-minimal",
  "valid": true,
  "message": {
    "type": "session",
    "message": { "type": "status", "payload": { "status": "server_info" } }
  }
}
```

TypeScript and Rust tests load the same lines. Valid fixtures must parse on both; invalid fixtures must fail on both with no panic.

- [ ] **Step 6: Verify generation and commit**

Run:

```bash
npm run generate:json-schema --workspace=@getpaseo/protocol
npm run check:json-schema --workspace=@getpaseo/protocol
node --test packages/protocol/scripts/generate-json-schema.test.mjs
cargo run -p paseo-wire-codegen -- --inbound packages/protocol/generated/json-schema/ws-inbound.json --outbound packages/protocol/generated/json-schema/ws-outbound.json --output crates/paseo-wire/src/generated.rs --check
cargo test -p paseo-wire --test schema_fixtures
npm run rust:lint
npm run typecheck
npm run lint
```

Expected: PASS and `git diff --exit-code` after a second generation run.

Commit:

```bash
git add packages/protocol crates/paseo-wire crates/paseo-wire-codegen fixtures/rust-migration/protocol Cargo.toml Cargo.lock
git commit -m "build: prove Rust wire generation"
```

### Task 5: Select the PTY and Terminal Model with a Parity Corpus

**Files:**

- Create: `scripts/rust-migration/capture-terminal-corpus.ts`
- Create: `fixtures/rust-migration/terminal/manifest.json`
- Create: `fixtures/rust-migration/terminal/cases/plain-echo.json`
- Create: `fixtures/rust-migration/terminal/cases/styles.json`
- Create: `fixtures/rust-migration/terminal/cases/unicode.json`
- Create: `fixtures/rust-migration/terminal/cases/wraps.json`
- Create: `fixtures/rust-migration/terminal/cases/cursor-erase.json`
- Create: `fixtures/rust-migration/terminal/cases/alternate-screen.json`
- Create: `fixtures/rust-migration/terminal/cases/bracketed-paste.json`
- Create: `fixtures/rust-migration/terminal/cases/osc-shell-integration.json`
- Create: `fixtures/rust-migration/terminal/cases/resize.json`
- Create: `fixtures/rust-migration/terminal/cases/scrollback.json`
- Create: `fixtures/rust-migration/terminal/cases/input-mode-replay.json`
- Create: `crates/paseo-terminal/src/model.rs`
- Create: `crates/paseo-terminal/src/pty.rs`
- Create: `crates/paseo-terminal/tests/model_corpus.rs`
- Create: `crates/paseo-terminal/tests/pty_lifecycle.rs`
- Create: `crates/paseo-terminal/benches/parse.rs`
- Modify: `docs/rust-migration/dependencies.md`
- Modify: `docs/rust-migration/dependencies.json`

**Interfaces:**

- Consumes: current `node-pty` + `@xterm/headless` behavior and terminal invariants in `docs/terminal-performance.md`.
- Produces: a selected `TerminalModel` implementation, a `PtyProcess` boundary, parity fixtures, and benchmark evidence.

- [ ] **Step 1: Define the terminal model contract and failing corpus test**

Use these interfaces:

```rust
pub trait TerminalModel: Send {
    fn process(&mut self, bytes: &[u8]);
    fn resize(&mut self, rows: u16, cols: u16);
    fn snapshot(&self, revision: u64) -> TerminalSnapshot;
    fn capture(&self, start: i64, end: i64, strip_ansi: bool) -> CapturedLines;
}

pub trait PtyProcess: Send {
    fn write(&mut self, bytes: &[u8]) -> Result<(), TerminalError>;
    fn resize(&mut self, rows: u16, cols: u16) -> Result<(), TerminalError>;
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalError>;
    fn terminate(&mut self, grace: Duration) -> Result<ExitStatus, TerminalError>;
}
```

The corpus test loads every manifest case, feeds chunks at recorded boundaries, applies recorded resizes, and compares the complete terminal snapshot JSON.

- [ ] **Step 2: Capture deterministic Node/xterm fixtures**

The capture script imports existing terminal code and records at least these cases: plain echo, 256 colors, truecolor, bold/italic/underline/inverse/hidden, wide Unicode, combining marks, emoji, soft/hard wraps, cursor save/restore, erase modes, alternate screen, bracketed paste, OSC title, shell integration markers, resize shrink/grow, 10,000-line scrollback, input-mode preamble, and snapshot replay revisions.

Each fixture records input chunks as base64, operations, rows/cols, xterm version, expected cells/scrollback/cursor/modes, and expected capture output. It must not contain machine paths or secrets.

- [ ] **Step 3: Evaluate terminal candidates deterministically**

Implement adapters for `vt100` 0.16 and `tattoy-wezterm-term` 0.1.0-fork.5 behind test-only Cargo features. Run the identical corpus against both. Do not use an unpublished `wezterm-term` Git dependency.

Selection rule:

1. Select `vt100` if every fixture passes and parse throughput is at least the Node baseline throughput minus its accepted noise envelope.
2. Otherwise select `tattoy-wezterm-term` if every fixture passes the same gate, it adds no more than 100 unique locked packages, and its stripped release fixture binary is no more than 12 MiB larger than the equivalent `vt100` fixture binary.
3. If neither passes every fixture, stop Phase 0 with fixture names and diffs. Do not weaken fixtures or combine models.

After selection, remove the rejected direct dependency and adapter, update the dependency record from `candidate` to `approved`/`rejected`, and retain the rejection evidence in the document.

- [ ] **Step 4: Prove portable-pty lifecycle**

The PTY integration test starts the user's non-interactive login shell in a temporary directory, writes `printf 'PASEO_PTY_OK\\n'`, resizes from 80x24 to 120x40, asserts the marker is read, terminates the process group, and confirms no child remains. The test uses a deadline only to fail; assertions never branch on timing.

- [ ] **Step 5: Verify, benchmark, and commit**

Run:

```bash
npx tsx scripts/rust-migration/capture-terminal-corpus.ts --output fixtures/rust-migration/terminal
cargo test -p paseo-terminal --test model_corpus
cargo test -p paseo-terminal --test pty_lifecycle
cargo bench -p paseo-terminal --bench parse
npm run rust:lint
npm run format
npm run typecheck
npm run lint
```

Expected: all fixtures PASS for the selected model, the PTY child is reaped, and benchmark JSON is copied to `/tmp/paseo-rust-migration/phase-0/terminal-rust.json`.

Commit:

```bash
git add scripts/rust-migration/capture-terminal-corpus.ts fixtures/rust-migration/terminal crates/paseo-terminal docs/rust-migration/dependencies.md docs/rust-migration/dependencies.json Cargo.toml Cargo.lock
git commit -m "test: prove Rust terminal fidelity"
```

### Task 6: Prove Relay Crypto, Provider Transports, and Portable Targets

**Files:**

- Create: `fixtures/rust-migration/relay/crypto-vectors.json`
- Create: `packages/relay/src/rust-crypto-vectors.test.ts`
- Create: `crates/paseo-client-core/src/crypto.rs`
- Create: `crates/paseo-client-core/tests/crypto_vectors.rs`
- Create: `crates/paseo-providers/src/sidecar.rs`
- Create: `crates/paseo-providers/src/acp.rs`
- Create: `crates/paseo-providers/src/mcp.rs`
- Create: `crates/paseo-providers/tests/sidecar_protocol.rs`
- Create: `crates/paseo-providers/tests/protocol_compile.rs`
- Create: `fixtures/rust-migration/providers/fake-sidecar.mjs`

**Interfaces:**

- Consumes: TweetNaCl relay behavior, official ACP and MCP Rust SDKs, and the temporary stateless sidecar rule.
- Produces: cross-language crypto proof, provider transport compile/runtime proof, and mobile-target compile evidence.

- [ ] **Step 1: Generate fixed cross-language crypto vectors**

Create committed vectors with fixed private/public keys, 24-byte nonces, UTF-8 and binary plaintext, expected ciphertext, base64 wire values, wrong-key failure, modified-ciphertext failure, and nonce-length failure. The TypeScript test first verifies the vectors against current TweetNaCl behavior.

Run:

```bash
npx vitest run packages/relay/src/rust-crypto-vectors.test.ts --bail=1
```

Expected: PASS before Rust code exists.

- [ ] **Step 2: Implement the Rust crypto adapter**

Expose only:

```rust
pub fn seal(peer_public_key: [u8; 32], private_key: [u8; 32], nonce: [u8; 24], plaintext: &[u8])
    -> Result<Vec<u8>, CryptoError>;

pub fn open(peer_public_key: [u8; 32], private_key: [u8; 32], nonce: [u8; 24], ciphertext: &[u8])
    -> Result<Vec<u8>, CryptoError>;
```

Use `crypto_box::SalsaBox`; zeroize temporary secret material if the selected crate exposes the feature without adding an unapproved dependency. Never log keys, plaintext, or ciphertext.

Run the Rust vector test. Expected: byte-for-byte PASS with TypeScript fixtures.

- [ ] **Step 3: Define and test the sidecar protocol**

Use newline-delimited JSON with a mandatory first handshake:

```json
{
  "type": "hello",
  "protocolVersion": 1,
  "provider": "claude",
  "capabilities": ["start", "resume", "cancel"]
}
```

Requests carry monotonically increasing `requestId`; responses repeat it; provider events carry `sessionId` and a normalized event payload; stderr is diagnostics only. Lines larger than 8 MiB, invalid JSON, duplicate response IDs, events before hello, and EOF with pending requests return typed errors and terminate the adapter.

The fake sidecar test exercises hello, start, one streamed event, cancel, resume, invalid line, crash, and graceful shutdown using a real child process.

- [ ] **Step 4: Compile official ACP and MCP transports**

Add minimal adapters that construct the official SDK client/server types behind the `ProviderAdapter`/daemon boundaries without implementing product behavior. The compile test asserts the released crate APIs support Tokio child-process transport, cancellation, capabilities, and server tool registration. If a required capability is absent, stop with the exact missing API; do not switch SDKs.

- [ ] **Step 5: Prove portable target boundaries**

Run:

```bash
cargo check -p paseo-wire --target aarch64-apple-ios
cargo check -p paseo-core --target aarch64-apple-ios
cargo check -p paseo-client-core --target aarch64-apple-ios
cargo check -p paseo-wire --target aarch64-linux-android
cargo check -p paseo-core --target aarch64-linux-android
cargo check -p paseo-client-core --target aarch64-linux-android
```

Expected: PASS. `paseo-terminal`, `paseo-daemon`, and `paseo-providers` are not required to compile for mobile.

- [ ] **Step 6: Verify and commit**

Run focused TypeScript/Rust tests, `npm run rust:lint`, `npm run typecheck`, and `npm run lint`.

Commit:

```bash
git add fixtures/rust-migration/relay fixtures/rust-migration/providers packages/relay/src/rust-crypto-vectors.test.ts crates/paseo-client-core crates/paseo-providers Cargo.toml Cargo.lock docs/rust-migration/dependencies.md docs/rust-migration/dependencies.json
git commit -m "test: prove Rust transport dependencies"
```

### Task 7: Rehearse Ten Historical Upstream Synchronizations Locally

**Files:**

- Create: `docs/rust-migration/ownership.json`
- Create: `docs/rust-migration/parity-ledger.json`
- Create: `scripts/rust-migration/classify-upstream-paths.mjs`
- Create: `scripts/rust-migration/classify-upstream-paths.test.mjs`
- Create: `scripts/rust-migration/replay-upstream-sync.mjs`
- Create: `docs/rust-migration/evidence/phase-0-upstream-replay.md`

**Interfaces:**

- Consumes: official `getpaseo/paseo` main and its ten most recent stable release tags.
- Produces: path classification rules and a local, non-pushing replay report used by Track U.

- [ ] **Step 1: Define ownership categories and tests**

`ownership.json` defines ordered rules for:

- `downstream`: `crates/**`, `packages/desktop-tauri/**`, `docs/rust-migration/**`, Rust migration scripts/workflows.
- `contract`: `packages/protocol/**`, `packages/client/**`, `packages/relay/**`.
- `port-required`: Node server/CLI/desktop paths only after the corresponding `retiredAfterPhase` is accepted.
- `upstream`: all remaining paths and unretired Node runtime paths.

The classifier test covers every category, rejects overlapping equally specific rules, rejects unknown category names, and verifies the catch-all is last.

- [ ] **Step 2: Implement a pure path classifier**

The classifier accepts newline-delimited paths on stdin and emits sorted JSON records containing `path`, `category`, `rule`, and `retiredAfterPhase`. It never invokes Git and never mutates the parity ledger.

- [ ] **Step 3: Implement read-only historical replay**

The replay script:

1. Fetches official tags into a namespaced local ref without modifying branches.
2. Selects the ten newest stable semver tags.
3. Creates temporary worktrees under `/tmp/paseo-rust-migration/upstream-replay`.
4. Replays each adjacent tag merge against a synthetic downstream commit that touches one representative downstream path.
5. Records clean merges, conflicts, contract changes, port-required changes, and changed generated artifacts.
6. Removes only the temporary worktrees it created.
7. Writes JSON raw data and the committed Markdown summary.

It never pushes, force-updates a branch, or modifies the current worktree.

- [ ] **Step 4: Evaluate the sync gate**

Phase 0 passes sync feasibility only when:

- No downstream path is silently replaced by an upstream merge.
- Every protocol/client/relay change is classified `contract`.
- Every retired runtime change would create a parity-ledger requirement.
- All conflicts have deterministic path categories.
- The median manual-conflict count and worst release are reported, not hidden.

- [ ] **Step 5: Verify and commit**

Run:

```bash
node --test scripts/rust-migration/classify-upstream-paths.test.mjs
node scripts/rust-migration/replay-upstream-sync.mjs --upstream https://github.com/getpaseo/paseo.git --count 10 --output /tmp/paseo-rust-migration/phase-0/upstream-replay.json
npm run format:files -- docs/rust-migration/ownership.json docs/rust-migration/parity-ledger.json docs/rust-migration/evidence/phase-0-upstream-replay.md scripts/rust-migration/classify-upstream-paths.mjs scripts/rust-migration/classify-upstream-paths.test.mjs scripts/rust-migration/replay-upstream-sync.mjs
npm run lint -- scripts/rust-migration/classify-upstream-paths.mjs scripts/rust-migration/classify-upstream-paths.test.mjs scripts/rust-migration/replay-upstream-sync.mjs
```

Commit:

```bash
git add docs/rust-migration scripts/rust-migration
git commit -m "test: rehearse upstream synchronization"
```

### Task 8: Prove the Tauri/Expo Host Boundary Without Product Cutover

**Files:**

- Create: `packages/desktop-tauri/package.json`
- Create: `packages/desktop-tauri/src-tauri/Cargo.toml`
- Create: `packages/desktop-tauri/src-tauri/build.rs`
- Create: `packages/desktop-tauri/src-tauri/tauri.conf.json`
- Create: `packages/desktop-tauri/src-tauri/capabilities/default.json`
- Create: `packages/desktop-tauri/src-tauri/src/lib.rs`
- Create: `packages/desktop-tauri/src-tauri/src/main.rs`
- Create: `crates/paseo-smoke-sidecar/Cargo.toml`
- Create: `crates/paseo-smoke-sidecar/src/main.rs`
- Create: `scripts/rust-migration/stage-smoke-sidecar.mjs`
- Create: `packages/desktop-tauri/src-tauri/binaries/.gitkeep`
- Create: `packages/app/src/desktop/host.shared.ts`
- Create: `packages/app/src/desktop/host.tauri.ts`
- Create: `packages/app/src/desktop/host.tauri.test.ts`
- Modify: `packages/app/src/desktop/host.ts`
- Modify: `packages/app/package.json`
- Modify: `package.json`
- Modify: `Cargo.toml`
- Modify: `.gitignore`
- Modify: `.github/workflows/ci.yml`

**Interfaces:**

- Consumes: existing `DesktopHostBridge`, Expo static export, and Tauri official dialog/shell/process/updater APIs.
- Produces: a development-only Tauri app that loads the real Expo export, exposes the existing bridge shape, opens one native dialog, and supervises a harmless mock sidecar.

- [ ] **Step 1: Make host resolution platform-neutral under test**

Move bridge types plus platform-neutral global lookup into `host.shared.ts`. Write a TypeScript unit test that sets `window.paseoDesktop` to a fake bridge and asserts the Tauri overlay's `getDesktopHost()` returns it without importing Electron-specific modules. Keep `host.ts` as the normal web/native facade and `getElectronHost()` as a compatibility wrapper used only by Electron-specific code.

Run:

```bash
npx vitest run packages/app/src/desktop/host.tauri.test.ts --bail=1
```

Expected: FAIL before the Tauri adapter exists, then PASS after the refactor.

- [ ] **Step 2: Expose the narrow Tauri bridge**

`host.tauri.ts` is selected only by `PASEO_WEB_PLATFORM=tauri`. It imports Tauri APIs, installs `window.paseoDesktop`, re-exports all shared bridge types, and provides the same `getDesktopHost()`, `isElectronRuntime()`, and `isElectronRuntimeMac()` compatibility exports as `host.ts`. It installs these bridge members:

- `platform`
- `dialog.ask` and `dialog.open`
- `opener.openUrl`
- `events.on`
- `window.getCurrentWindow().isFullscreen`
- `invoke("smoke.sidecar.status")`

Every unsupported optional method is absent, not a throwing placeholder. Tauri imports exist only in this overlay module. Add only the required `@tauri-apps/api` and official plugin packages to `packages/app/package.json`; Metro excludes them from non-Tauri bundles because no base/native file imports them.

- [ ] **Step 3: Configure least-privilege Tauri commands**

Create `packages/desktop-tauri/package.json` with name `@getpaseo/desktop-tauri`, `private: true`, and only these scripts:

```json
{
  "dev": "tauri dev",
  "build": "tauri build"
}
```

Use `@tauri-apps/cli` major version 2 as a dev dependency. The Rust package name is `paseo-desktop-tauri`; its `tauri.conf.json` points `frontendDist` at the Expo export under `packages/app/dist` and its development URL at the explicitly configured Expo web server.

The Rust host exposes exactly two commands: `smoke_sidecar_status` and `smoke_echo`. The capability file grants only these commands, dialog access, opener access for `https://` URLs, and spawn permission for the named smoke sidecar with no arbitrary arguments. Do not grant generic filesystem or shell execution.

The `paseo-smoke-sidecar` binary prints one JSON readiness line, waits for EOF, and exits; it never contacts a daemon or user state. `stage-smoke-sidecar.mjs` runs `cargo build -p paseo-smoke-sidecar`, reads `rustc --print host-tuple`, and copies the built executable to the exact Tauri `externalBin` name `packages/desktop-tauri/src-tauri/binaries/paseo-smoke-sidecar-$TARGET_TRIPLE` without committing the copied binary. Add these exact rules to `.gitignore` while retaining a committed `.gitkeep`:

```gitignore
packages/desktop-tauri/src-tauri/binaries/*
!packages/desktop-tauri/src-tauri/binaries/.gitkeep
```

- [ ] **Step 4: Add development build commands**

Add root scripts:

```json
{
  "build:app:tauri": "npm run build:app-deps:clean && cd packages/app && cross-env PASEO_WEB_PLATFORM=tauri npx expo export --platform web",
  "dev:desktop:tauri:smoke": "npm run dev --workspace=@getpaseo/desktop-tauri",
  "build:desktop:tauri:smoke": "npm run build:app:tauri && node scripts/rust-migration/stage-smoke-sidecar.mjs && npm run build --workspace=@getpaseo/desktop-tauri"
}
```

Add `packages/desktop-tauri` to npm workspaces and its Tauri crate to the Cargo workspace.

Update the Phase 0 Rust CI job so Ubuntu runs workspace checks with `--exclude paseo-desktop-tauri`; add a macOS-only Tauri smoke job that builds `paseo-desktop-tauri` and the Expo/Tauri package. Phase 0 does not install WebKitGTK or claim Linux Tauri support. Phase 8 owns Linux host dependencies and packaging.

- [ ] **Step 5: Run the smoke proof**

Run:

```bash
npm run build:app:tauri
npm run typecheck --workspace=@getpaseo/app
npx vitest run packages/app/src/desktop/host.tauri.test.ts --bail=1
cargo test -p paseo-desktop-tauri
npm run build:desktop:tauri:smoke
```

Then launch the development app without touching port `6767`, verify the real Expo screen renders, the native dialog returns its result, and sidecar status changes from `starting` to `ready` to `stopped` on app exit. Record a screenshot and logs under `/tmp/paseo-rust-migration/phase-0/tauri-smoke/`.

- [ ] **Step 6: Verify and commit**

Run `npm run format`, `npm run typecheck`, `npm run lint`, focused Rust checks, and dependency policy checks.

Commit:

```bash
git add packages/desktop-tauri packages/app/src/desktop packages/app/package.json crates/paseo-smoke-sidecar scripts/rust-migration/stage-smoke-sidecar.mjs package.json package-lock.json Cargo.toml Cargo.lock docs/rust-migration/dependencies.md docs/rust-migration/dependencies.json .gitignore .github/workflows/ci.yml
git commit -m "test: prove Tauri Expo host boundary"
```

### Task 9: Produce the GO/NO_GO Evidence and Numeric Budgets

**Files:**

- Create: `scripts/rust-migration/build-performance-budgets.mjs`
- Create: `scripts/rust-migration/build-performance-budgets.test.mjs`
- Create: `docs/rust-migration/performance-budgets.json`
- Create: `docs/rust-migration/evidence/phase-0-summary.md`
- Modify: `docs/rust-migration/status.md`
- Modify: `docs/rust-migration/dependencies.md`
- Modify: `docs/rust-migration/parity-ledger.json`

**Interfaces:**

- Consumes: all Phase 0 raw artifacts and committed proof results.
- Produces: numeric future gates and the only artifact authorized to unlock Phase 1.

- [ ] **Step 1: Test budget calculation**

The budget builder test uses fixed baseline summaries and asserts:

```js
assert.deepEqual(noRegressionBudget({ median: 100, mad: 2 }), {
  baseline: 100,
  noiseAllowance: 6,
  maximum: 106,
});
```

The rule is `noiseAllowance = max(5% of median, 3 * MAD)`. Lower-is-better metrics use `maximum`; throughput uses `minimum = median - noiseAllowance`. The script never fabricates a resource-improvement percentage.

- [ ] **Step 2: Build proposed budgets from raw evidence**

Generate budgets for cold start, idle RSS, idle CPU, wakeups, terminal p50/p95/p99, burst throughput, relay p50/p95/p99, package size, and eight-hour growth. Metrics not measurable in Phase 0 carry `gatePhase` set to the first phase that can measure them and a baseline source, not a numeric guess.

Set top-level `status` to `proposed` and include the baseline Git SHA, machine fingerprint, sample count, formula version, and raw artifact SHA-256 hashes.

- [ ] **Step 3: Assemble the evidence report**

The summary uses the master evidence template and includes explicit PASS/FAIL rows for:

- Rust workspace/toolchain/policy
- Zod -> JSON Schema -> Rust generation
- Shared protocol corpus
- Terminal model selection and PTY lifecycle
- Crypto vectors
- ACP/MCP compile proof
- Sidecar protocol
- iOS/Android portable compilation
- Ten-release upstream replay
- Tauri/Expo/dialog/sidecar smoke
- Node/Electron baseline completeness

It names the selected/rejected terminal dependencies and every remaining risk. It ends with exactly one recommendation: `GO`, `NO_GO`, or `REVISE_PROGRAM`. No conditional recommendation is allowed.

- [ ] **Step 4: Independent review checkpoint**

A reviewer reruns all focused proof commands from clean generated outputs and checks raw artifact hashes. If accepted, change `performance-budgets.json.status` to `accepted`, set `status.md` to:

```markdown
- Program state: `PHASE_0_ACCEPTED`
- Current phase: `U - upstream synchronization`
- Accepted evidence: `<phase-0 implementation commit SHA>`
- Shipping daemon: `Node`
- Shipping desktop: `Electron`
- Next authorized plan: `2026-07-14-paseo-rust-upstream-sync.md`
- Blocking sync conflicts: `none`
```

If rejected, set program state `PHASE_0_REJECTED`, keep Phase 1 unauthorized, and list the exact failed gate.

- [ ] **Step 5: Final Phase 0 verification and commit**

Run:

```bash
node --test scripts/rust-migration/build-performance-budgets.test.mjs
node scripts/rust-migration/build-performance-budgets.mjs --baseline /tmp/paseo-rust-migration/phase-0/node-baseline.json --output docs/rust-migration/performance-budgets.json
npm run format
npm run format:check
npm run typecheck
npm run lint
npm run rust:format:check
cargo check --workspace --all-targets
npm run rust:lint
node scripts/rust-migration/check-dependencies.mjs
```

Do not run the full test suite locally. Push and require green CI for full Rust workspace and existing repository matrices.

Commit:

```bash
git add docs/rust-migration scripts/rust-migration
git commit -m "docs: record Rust migration feasibility gate"
```

## Phase 0 Completion Gate

Phase 0 is complete only when:

- [ ] Every task commit has been reviewed independently.
- [ ] Generated outputs are deterministic from a clean checkout.
- [ ] The dependency checker reports no git, unreviewed, or target-leaking dependencies.
- [ ] The complete shared wire corpus passes in TypeScript and Rust.
- [ ] One terminal model passes every fixture and the PTY process is reaped.
- [ ] Relay crypto is byte-compatible and rejects tampering.
- [ ] Official ACP/MCP SDKs satisfy required compile-time capabilities.
- [ ] Sidecar failure cannot panic or retain pending requests.
- [ ] Portable crates compile for iOS and Android targets.
- [ ] Historical sync replay classifies every conflict and contract change.
- [ ] Tauri loads the Expo export, invokes a native dialog, and supervises only its mock child.
- [ ] Numeric budgets are accepted rather than merely proposed.
- [ ] CI is green and `phase-0-summary.md` recommends `GO`.
