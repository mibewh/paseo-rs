# Paseo Rust Migration Phase Charters Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Define decision-complete deliverables, fixed subsystem boundaries, acceptance scenarios, and planning inputs for Phases 1-8 without asking execution agents to guess around evidence that Phase 0 has not produced yet.

**Architecture:** These charters are contracts for later micro-plans, not authorization to implement several phases at once. Each charter consumes the previous phase's committed evidence and preserves the crate, protocol, persistence, and cutover rules in the master program plan.

**Tech Stack:** Rust workspace crates defined by the program plan, upstream React/Expo UI, current Paseo WebSocket protocol and JSON persistence, Tauri 2, UniFFI evaluation for mobile.

## Global Constraints

- The master program plan at `docs/superpowers/plans/2026-07-14-paseo-rust-program.md` governs every charter.
- Do not execute a charter directly; first convert it into a writing-plans micro-plan using current source paths and accepted predecessor evidence.
- Do not combine phases or start a later phase to work around a failed gate.
- Do not replace accepted dependencies, interfaces, budgets, or ownership rules without a program-level design review.
- Every phase must leave a working, independently testable product slice and an evidence bundle.

---

## Phase 1: Production Wire and Rust Client Transport

### Fixed deliverable

- Productionize `paseo-wire` generation from upstream Zod schemas.
- Implement JSON WebSocket envelope parsing/serialization and manual terminal/file binary codecs.
- Implement `paseo-client-core` transport state: connect, hello, ping/pong, session envelopes, reconnect, capability cache, and typed subscriptions.
- Keep relay encryption out of this phase; direct local WebSocket is the first transport.

### Required public interfaces

```rust
pub trait DaemonTransport: Send {
    async fn send(&mut self, message: WSOutboundMessage) -> Result<(), TransportError>;
    async fn next(&mut self) -> Result<Option<WSInboundMessage>, TransportError>;
    async fn close(&mut self) -> Result<(), TransportError>;
}

pub struct DaemonClient<T: DaemonTransport> {
    transport: T,
    server_info: Option<ServerInfoStatusPayload>,
}

impl<T: DaemonTransport> DaemonClient<T> {
    pub async fn connect(transport: T, identity: ClientIdentity) -> Result<Self, ClientError>;
    pub fn server_info(&self) -> Option<&ServerInfoStatusPayload>;
    pub async fn request(&mut self, message: SessionOutboundMessage)
        -> Result<SessionInboundMessage, ClientError>;
}
```

### Micro-plan must cover

- Deterministic schema artifacts and stale-generation CI failure.
- Shared JSON fixture corpus validated by Zod and Serde.
- Unknown-field and optional-field behavior.
- Discriminated union coverage and explicit post-validation normalization.
- Exact binary-frame byte fixtures.
- Node client -> Rust fixture server and Rust client -> Node fixture server.
- Cancellation, close, malformed frame, oversized frame, reconnect, and request-correlation failures.

### Exit scenarios

1. Current Node client connects to a Rust fixture server, receives `server_info`, sends one session request, and parses the response.
2. Rust client connects to the current Node daemon in an isolated home and lists workspaces without changing state.
3. Six-month fixtures parse in Rust, and current Rust output remains acceptable to the older fixture validator.
4. `cargo check -p paseo-client-core --target aarch64-apple-ios` and Android equivalent pass with default features disabled.

## Phase 2: Rust Daemon Substrate and Storage

### Fixed deliverable

- Start an isolated Axum daemon with authentication, liveness, WebSocket sessions, server info, daemon configuration, and workspace registry operations.
- Preserve file names, JSON shapes, unknown fields, permissions, and atomic-write semantics used by the Node daemon.
- Render the existing app's host/workspace selection against the Rust daemon.

### Required public interfaces

```rust
#[async_trait::async_trait]
pub trait AtomicJsonStore<T>: Send + Sync {
    async fn load(&self) -> Result<Option<T>, StorageError>;
    async fn save(&self, value: &T) -> Result<(), StorageError>;
}

#[async_trait::async_trait]
pub trait WorkspaceRepository: Send + Sync {
    async fn list(&self) -> Result<Vec<Workspace>, StorageError>;
    async fn upsert(&self, workspace: Workspace) -> Result<(), StorageError>;
    async fn archive(&self, workspace_id: &WorkspaceId) -> Result<(), StorageError>;
}
```

All persisted structs include a flattened unknown-field map. Saves write a sibling temporary file, flush file contents, rename atomically, and fsync the parent directory where supported.

### Micro-plan must cover

- Configuration precedence and path resolution from `PASEO_HOME`.
- Password/bootstrap authentication and origin checks.
- Per-client sessions, server-info broadcasts, and graceful shutdown.
- Workspace bootstrap/reconciliation, title/pin/archive, and same-CWD isolation.
- Node -> Rust -> Node persistence round trips using copied fixtures.
- Failure injection for truncated input, permission denial, interrupted temporary files, and concurrent saves.

### Exit scenarios

1. Existing app authenticates to Rust and displays the same workspace list as Node from copied state.
2. A workspace mutation made by Rust is read correctly by Node after Rust exits.
3. Unknown fields survive a load/mutate/save cycle byte-semantically except for documented formatting.
4. Killing Rust between temp-file flush and rename leaves the last committed file readable.

## Phase 3: Terminal Runtime and Initial Rust CLI

### Fixed deliverable

- Implement PTY sessions, the selected terminal model, activity state, output coalescing, snapshot/replay, capture, and terminal WebSocket RPCs.
- Implement Rust CLI connection/config/output foundations and the `terminal ls/create/send-keys/capture/kill` command group.
- Preserve the existing xterm UI and binary stream contract.

### Required public interfaces

```rust
pub trait TerminalManager: Send + Sync {
    async fn create(&self, request: CreateTerminal) -> Result<TerminalHandle, TerminalError>;
    async fn list(&self, workspace: &WorkspaceId) -> Result<Vec<TerminalSummary>, TerminalError>;
    async fn write(&self, id: &TerminalId, bytes: &[u8]) -> Result<(), TerminalError>;
    async fn resize(&self, id: &TerminalId, size: TerminalSize) -> Result<(), TerminalError>;
    async fn snapshot(&self, id: &TerminalId) -> Result<TerminalSnapshot, TerminalError>;
    async fn capture(&self, id: &TerminalId, range: CaptureRange)
        -> Result<CapturedLines, TerminalError>;
    async fn kill(&self, id: &TerminalId) -> Result<(), TerminalError>;
}
```

### Micro-plan must cover

- Leading-plus-trailing 5 ms coalescing and last-chunk revision ownership.
- Flush-before-title/snapshot/exit ordering.
- Backpressure snapshot gate using the existing 256 KB output and 4 MB client-buffer thresholds.
- Input-mode replay preamble, alternate screen, Unicode/wide cells, wrap flags, resize, scrollback, and process groups.
- POSIX process termination first; isolate Windows job-object work behind a port for Phase 8.
- CLI table/JSON/YAML/quiet output compatibility and exit codes.

### Exit scenarios

1. Existing app opens a real shell through Rust and survives reconnect with an identical snapshot.
2. Golden terminal corpus is cell-for-cell equivalent to Node.
3. The existing terminal latency benchmark runs against both daemons; Rust stays within the accepted budget.
4. Rust terminal CLI commands return output compatible with existing command schemas.

## Phase 4: Agent Lifecycle and Provider Parity

### Fixed deliverable

- Implement the single Rust agent lifecycle/timeline reducer and persistence owner.
- Implement providers in this order: deterministic fake, ACP family, Codex app-server, Pi RPC, OpenCode HTTP/SSE, Claude sidecar.
- Support create, prompt, stream, permission, cancel, stop, resume, reload, import, archive, delete, rewind, modes, models, usage, subagents, and failure recovery.

### Required event rule

Every provider maps into `ProviderEvent`; only the lifecycle reducer produces `AgentSnapshot`, `AgentTimelineItem`, permission state, and durable writes. Provider adapters cannot emit WebSocket messages or write agent files directly.

### Micro-plan must cover

- One separate reviewed task per provider family.
- Contract fixtures captured from existing deterministic provider tests.
- Timeline ordering/deduplication, tool-call identity, permission races, cancellation, late events, sidechains/subagents, and resume hydration.
- Provider discovery and executable resolution.
- Claude sidecar protocol versioning, crash containment, stderr diagnostics, and shutdown.
- Real-provider tests only in existing `*.real.e2e.test.ts`/CI lanes; deterministic adapters in default CI.

### Exit scenarios

1. The same scripted fake-provider transcript produces identical normalized snapshots and timelines in Node and Rust.
2. Each real provider completes launch, prompt, tool/permission, cancel, resume, and shutdown smoke tests.
3. Rust-created persistence can be inspected and archived by the Node daemon after Rust exits.
4. A sidecar crash cannot corrupt lifecycle state or leave an agent falsely running.

## Phase 5: Remaining Daemon Services, Relay, and Full CLI

### Fixed deliverable

- Port remaining shipping daemon capabilities: Git/worktrees/checkouts, file explorer/upload/download, attachments, project config/scripts, MCP, schedules, loops, chat, service proxy, notifications, speech ports, managed processes, and relay.
- Complete Rust CLI command parity.
- Make Rust daemon the opt-in preview candidate.

### Required subsystem order

1. Read-only workspace Git snapshot and watchers.
2. Git mutations/worktree lifecycle through installed Git CLI.
3. Files and attachments.
4. MCP and agent tools.
5. Chat, schedules, and loops.
6. Service proxy and notifications.
7. Relay E2EE and connection offers.
8. Speech provider ports and existing sidecar/native implementations.
9. Remaining CLI groups and daemon supervision.

### Micro-plan must cover

- An explicit RPC parity inventory generated from protocol message tags.
- Real filesystem and Git repositories in temporary directories.
- NaCl-compatible cross-language relay vectors, nonce handling, replay rejection, and reconnect cutover.
- Scheduler restart/deduplication and clock injection.
- MCP official Rust SDK behavior and tool schema parity.
- No direct `git2`/`gix` mutations; installed Git CLI remains authoritative.
- Speech remains adapter-owned and may use a sidecar until native inference passes platform/package-size gates.

### Exit scenarios

1. Every non-browser protocol request tag is classified as implemented, intentionally host-owned, or blocked by a named later phase.
2. Existing app E2E runs against Rust daemon in CI, excluding browser automation and explicitly approved real-provider lanes.
3. Rust CLI passes the existing command/output matrix against Rust daemon.
4. Remote relay connection survives reconnect and passes TypeScript/Rust crypto vectors.

## Phase 6: Tauri macOS Core Release

### Fixed deliverable

- Replace Electron host responsibilities required by the core release: daemon supervision, local transport, windows, menus, dialogs, notifications, opener/editor targets, attachments, settings, diagnostics, CLI install, skills sync, signed updates, deep links, and window state.
- Build and sign Apple Silicon and Intel macOS artifacts.
- Do not implement embedded browser automation in this phase.

### Desktop rule

The app continues calling `window.paseoDesktop`. The `host.tauri.ts` Metro overlay installs an object satisfying `DesktopHostBridge`; only that adapter imports `@tauri-apps/*` APIs.

Add canonical `isDesktopRuntime()` and `isDesktopRuntimeMac()` helpers in this phase. Keep `isElectronRuntime()` aliases only as dated `COMPAT(desktopRuntimeNaming)` shims until Electron code is retired; do not perform the broad rename during Phase 0 because it would enlarge recurring upstream conflicts without proving host parity.

### Micro-plan must cover

- `.tauri.ts(x)` Metro overlay and `PASEO_WEB_PLATFORM=tauri` export.
- Least-privilege Tauri capabilities with no broad shell/filesystem grant.
- Rust daemon sidecar discovery, ownership, readiness, crash recovery, and quit lifecycle.
- Local Unix-socket transport on macOS.
- Multiple windows, pending open-project routing, drag/drop, badge, updater signing, and rollback.
- Existing Electron bridge contract tests reused against a Tauri fake/driver.
- Notarized DMG/update artifacts in CI; secrets never exposed to fork PRs.

### Exit scenarios

1. Fresh install launches, supervises Rust daemon, opens a project, runs an agent, and updates itself.
2. App quit leaves no owned daemon child; attaching to an external daemon does not kill it.
3. Core desktop parity matrix passes on Apple Silicon and Intel CI/hardware.
4. Missing browser capability is reported once through server/host capabilities and never simulated through fallback RPCs.

## Phase 7: Portable Rust Client Core on Mobile

### Fixed deliverable

- Move daemon connection, authentication, relay E2EE, capabilities, timeline reduction, and reconnect policy from TypeScript client runtime into `paseo-client-core` for Expo iOS and Android.
- Preserve the React Native UI and native Expo features.
- Choose the binding mechanism only from Phase 0/6 evidence; default candidate is UniFFI.

### Required binding surface

Expose coarse asynchronous operations and an event stream, not individual Serde structs or Tokio internals:

```rust
pub trait MobileClient {
    async fn connect(&self, target: HostTarget) -> Result<(), MobileClientError>;
    async fn disconnect(&self) -> Result<(), MobileClientError>;
    async fn send(&self, command: ClientCommand) -> Result<RequestId, MobileClientError>;
    fn subscribe(&self) -> ClientEventStream;
}
```

### Micro-plan must cover

- Binding code generation and reproducible Xcode/Gradle integration.
- Runtime ownership, callback threading, cancellation, background/foreground reconnect, and teardown.
- React store adapter with exactly one timeline/capability source of truth.
- iOS and Android relay vectors and offline/reconnect behavior.
- Binary size, startup, memory, and crash-symbol packaging.

### Exit scenarios

1. iOS and Android connect locally and through relay using Rust client core.
2. Background/foreground and network handoff do not duplicate timeline items or requests.
3. Removing the TypeScript transport implementation does not change UI component APIs.
4. Mobile performance stays within committed Phase 7 budgets derived from the Expo baseline.

## Phase 8: Browser Automation and Other Desktop Platforms

### Fixed deliverable

- Reproduce the existing browser tab and automation command contract without Electron.
- Complete Windows and Linux daemon supervision, local IPC, packaging, updating, and native desktop integrations.
- Replace any remaining Node provider sidecar through a stable provider protocol or report the explicit provider exception; do not silently count a permanent sidecar as full Rust parity.
- Retire Electron only after two stable downstream releases.

### Browser decision gate

Before implementation, run a dedicated spike against the then-current Tauri/Wry/webview APIs. The micro-plan must select one of these already-approved outcomes:

1. Tauri child webviews plus platform automation satisfy the complete command corpus.
2. A separately sandboxed browser helper process implements the existing `DesktopBrowserBridge` contract.
3. If neither satisfies trusted input, full-page screenshots, dialogs, uploads, snapshots, and tab lifecycle, stop the phase and retain Electron distribution; do not ship partial automation as parity.

### Micro-plan must cover

- All browser automation protocol commands, including trusted input and deterministic screenshots.
- Per-workspace/browser partition isolation and cleanup.
- Navigation, popup, dialog, file upload, logs, evaluation, resize, and crash recovery.
- Windows named pipes/job objects/installer/updater and Linux sockets/process groups/package formats.
- Migration and rollback between Electron and Tauri settings/state.

### Exit scenarios

1. The complete existing browser automation test corpus passes without Electron.
2. Browser helper/webview compromise cannot invoke unrestricted daemon, shell, or filesystem capabilities.
3. Windows and Linux core desktop parity matrices pass.
4. No Node/TypeScript sidecar remains for `FULL_RUST_PARITY`; otherwise the program ends in the named provider-exception state.
5. Two stable Tauri releases complete without rollback before Electron packaging and code are removed.

## Charter Verification

Before using these charters to write a phase plan:

- [ ] Confirm every referenced predecessor artifact exists and is accepted.
- [ ] Confirm Track U has synchronized the latest upstream main and there is no open contract-class sync conflict.
- [ ] Compare the charter's message and feature inventory to current protocol tags.
- [ ] Update the charter first if upstream product behavior changed; never silently reinterpret it inside an implementation plan.
- [ ] Have a reviewer verify that the new micro-plan leaves no dependency, ownership, fallback, or acceptance choice to its executor.
