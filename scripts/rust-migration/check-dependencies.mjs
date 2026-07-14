import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PORTABLE_PACKAGES = new Set(["paseo-wire", "paseo-core", "paseo-client-core"]);
const CRATES_IO_SOURCE = "registry+https://github.com/rust-lang/crates.io-index";
const POLICY_URL = new URL("../../docs/rust-migration/dependencies.json", import.meta.url);
const WORKSPACE_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function compareVersions(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) {
      return left[index] - right[index];
    }
  }
  return 0;
}

function parseVersion(value) {
  if (value.includes("-")) {
    return null;
  }
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(value);
  if (!match) {
    return null;
  }
  const specified = match.slice(1).filter((part) => part !== undefined).length;
  return {
    specified,
    version: match.slice(1, 4).map((part) => Number(part ?? 0)),
  };
}

function incrementVersion(version, index) {
  const upper = [...version];
  upper[index] += 1;
  for (let reset = index + 1; reset < upper.length; reset += 1) {
    upper[reset] = 0;
  }
  return upper;
}

function caretUpper({ specified, version }) {
  const nonZero = version.findIndex((part) => part !== 0);
  if (nonZero >= 0) {
    return incrementVersion(version, nonZero);
  }
  return incrementVersion(version, Math.max(0, specified - 1));
}

function tighterLower(current, candidate) {
  if (!candidate) {
    return current;
  }
  if (!current) {
    return candidate;
  }
  const comparison = compareVersions(candidate.version, current.version);
  if (comparison !== 0) {
    return comparison > 0 ? candidate : current;
  }
  return { version: current.version, inclusive: current.inclusive && candidate.inclusive };
}

function tighterUpper(current, candidate) {
  if (!candidate) {
    return current;
  }
  if (!current) {
    return candidate;
  }
  const comparison = compareVersions(candidate.version, current.version);
  if (comparison !== 0) {
    return comparison < 0 ? candidate : current;
  }
  return { version: current.version, inclusive: current.inclusive && candidate.inclusive };
}

function wildcardRange(value) {
  const parts = value.split(".");
  const wildcardIndex = parts.findIndex((part) => part === "*" || /^x$/i.test(part));
  if (wildcardIndex < 1 || parts.slice(wildcardIndex).some((part) => !/^(?:\*|x)$/i.test(part))) {
    return null;
  }
  const parsed = parseVersion(parts.slice(0, wildcardIndex).join("."));
  if (!parsed) {
    return null;
  }
  return {
    lower: { version: parsed.version, inclusive: true },
    upper: {
      version: incrementVersion(parsed.version, wildcardIndex - 1),
      inclusive: false,
    },
  };
}

function comparatorRange(comparator) {
  const match = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(comparator.trim());
  if (!match) {
    return null;
  }
  const operator = match[1] ?? "^";
  const value = match[2];
  if (/[x*]/i.test(value)) {
    return operator === "^" ? wildcardRange(value) : null;
  }
  const parsed = parseVersion(value);
  if (!parsed) {
    return null;
  }
  const bound = {
    version: parsed.version,
    inclusive: !operator.includes(">") || operator === ">=",
  };

  if (operator === ">=" || operator === ">") {
    return { lower: bound, upper: null };
  }
  if (operator === "<=" || operator === "<") {
    return {
      lower: null,
      upper: { version: parsed.version, inclusive: operator === "<=" },
    };
  }
  if (operator === "=") {
    return parsed.specified === 3
      ? {
          lower: { version: parsed.version, inclusive: true },
          upper: { version: parsed.version, inclusive: true },
        }
      : null;
  }
  const upper =
    operator === "~"
      ? incrementVersion(parsed.version, parsed.specified === 1 ? 0 : 1)
      : caretUpper(parsed);
  return {
    lower: { version: parsed.version, inclusive: true },
    upper: { version: upper, inclusive: false },
  };
}

function parseRequirementBranch(branch) {
  const comparators = branch.split(",").map((part) => part.trim());
  if (comparators.some((part) => part.length === 0)) {
    return null;
  }
  let range = { lower: null, upper: null };
  for (const comparator of comparators) {
    const next = comparatorRange(comparator);
    if (!next) {
      return null;
    }
    range = {
      lower: tighterLower(range.lower, next.lower),
      upper: tighterUpper(range.upper, next.upper),
    };
  }
  return range;
}

function isNonEmptyRange(range) {
  if (!range.lower || !range.upper) {
    return false;
  }
  const comparison = compareVersions(range.lower.version, range.upper.version);
  return comparison < 0 || (comparison === 0 && range.lower.inclusive && range.upper.inclusive);
}

function isContainedInBand(range, lower, upper) {
  if (!isNonEmptyRange(range) || compareVersions(range.lower.version, lower) < 0) {
    return false;
  }
  const upperComparison = compareVersions(range.upper.version, upper);
  return upperComparison < 0 || (upperComparison === 0 && !range.upper.inclusive);
}

function requirementMatches(declared, policyRequirement) {
  if (policyRequirement.startsWith("=")) {
    return declared.replaceAll(" ", "") === policyRequirement.replaceAll(" ", "");
  }
  const approved = parseVersion(policyRequirement);
  if (!approved || approved.specified > 2) {
    return false;
  }
  const approvedUpper = incrementVersion(approved.version, approved.specified - 1);
  const branches = declared.split("||").map((branch) => parseRequirementBranch(branch.trim()));
  return (
    branches.length > 0 &&
    branches.every((branch) => branch && isContainedInBand(branch, approved.version, approvedUpper))
  );
}

function checkDirectDependency(owner, dependency, policy, workspaceMemberPaths) {
  const diagnostics = [];

  if (dependency.source?.startsWith("git+")) {
    diagnostics.push(`UNAPPROVED_GIT_SOURCE ${owner} -> ${dependency.name}: ${dependency.source}`);
  }
  if (dependency.source?.startsWith("registry+") && dependency.source !== CRATES_IO_SOURCE) {
    diagnostics.push(
      `UNAPPROVED_REGISTRY_SOURCE ${owner} -> ${dependency.name}: ${dependency.source}`,
    );
  }

  if (dependency.source === null) {
    const memberPath = workspaceMemberPaths.get(dependency.name);
    if (!dependency.path || !memberPath || resolve(dependency.path) !== memberPath) {
      diagnostics.push(
        `UNAPPROVED_PATH_SOURCE ${owner} -> ${dependency.name}: ${dependency.path ?? "<missing path>"} is not a workspace member`,
      );
    }
    return diagnostics;
  }

  const record = policy.crates[dependency.name];
  if (!record) {
    diagnostics.push(
      `UNREVIEWED_CRATE ${owner} -> ${dependency.name}: no dependency policy record`,
    );
    return diagnostics;
  }

  const allowedOwners = [...(record.owners ?? [])].sort();
  if (!allowedOwners.includes(owner)) {
    diagnostics.push(
      `UNAPPROVED_DEPENDENCY_OWNER ${owner} -> ${dependency.name}: allowed owners ${allowedOwners.join(", ") || "<none>"}`,
    );
  }
  if (record.decisionState !== "approved") {
    diagnostics.push(
      `CANDIDATE_NOT_APPROVED ${owner} -> ${dependency.name}: decision state ${record.decisionState ?? "missing"}`,
    );
  }
  if (PORTABLE_PACKAGES.has(owner) && !record.scope.includes("portable")) {
    diagnostics.push(
      `PORTABLE_TARGET_LEAK ${owner} -> ${dependency.name}: dependency is not scoped portable`,
    );
  }
  if (!requirementMatches(dependency.req, record.requirement)) {
    diagnostics.push(
      `VERSION_POLICY_MISMATCH ${owner} -> ${dependency.name}: declared ${dependency.req}, policy ${record.requirement}`,
    );
  }

  return diagnostics;
}

export function checkDependencies(metadata, policy) {
  const workspaceMembers = new Set(metadata.workspace_members);
  const workspaceMemberPaths = new Map(
    metadata.packages
      .filter((cargoPackage) => workspaceMembers.has(cargoPackage.id) && cargoPackage.manifest_path)
      .map((cargoPackage) => [cargoPackage.name, resolve(dirname(cargoPackage.manifest_path))]),
  );
  const diagnostics = [];

  for (const cargoPackage of metadata.packages) {
    if (cargoPackage.source?.startsWith("git+")) {
      diagnostics.push(`UNAPPROVED_GIT_SOURCE ${cargoPackage.name}: ${cargoPackage.source}`);
    }
    if (cargoPackage.source?.startsWith("registry+") && cargoPackage.source !== CRATES_IO_SOURCE) {
      diagnostics.push(`UNAPPROVED_REGISTRY_SOURCE ${cargoPackage.name}: ${cargoPackage.source}`);
    }
    if (cargoPackage.source === null && !workspaceMembers.has(cargoPackage.id)) {
      diagnostics.push(
        `UNAPPROVED_PATH_SOURCE ${cargoPackage.name}: ${cargoPackage.manifest_path ?? "<missing manifest path>"} is not a workspace member`,
      );
    }
  }

  for (const workspacePackage of metadata.packages) {
    if (!workspaceMembers.has(workspacePackage.id)) {
      continue;
    }

    for (const dependency of workspacePackage.dependencies) {
      if (dependency.kind !== null && dependency.kind !== "build") {
        continue;
      }
      diagnostics.push(
        ...checkDirectDependency(workspacePackage.name, dependency, policy, workspaceMemberPaths),
      );
    }
  }

  return diagnostics.sort();
}

function summarize(metadata) {
  const workspaceMembers = new Set(metadata.workspace_members);
  const workspacePackages = metadata.packages.filter((cargoPackage) =>
    workspaceMembers.has(cargoPackage.id),
  );
  const directExternal = workspacePackages.flatMap((cargoPackage) =>
    cargoPackage.dependencies.filter(
      (dependency) =>
        (dependency.kind === null || dependency.kind === "build") && dependency.source !== null,
    ),
  );
  const gitSources = metadata.packages.filter((cargoPackage) =>
    cargoPackage.source?.startsWith("git+"),
  );

  const packageLabel = workspacePackages.length === 1 ? "package" : "packages";
  const dependencyLabel = directExternal.length === 1 ? "dependency" : "dependencies";
  return `${workspacePackages.length} workspace ${packageLabel}, ${directExternal.length} direct external ${dependencyLabel}, ${gitSources.length} Git sources`;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

export function loadLockedCargoMetadata(workspaceRoot = WORKSPACE_ROOT) {
  if (!existsSync(join(workspaceRoot, "Cargo.lock"))) {
    throw new Error("MISSING_CARGO_LOCK Cargo.lock does not exist");
  }

  try {
    return JSON.parse(
      execFileSync("cargo", ["metadata", "--format-version", "1", "--locked"], {
        cwd: workspaceRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    throw new Error(`LOCKED_METADATA_FAILED ${detail}`, { cause: error });
  }
}

export function resolveMetadataInput(stdin, loadLockedMetadata = () => loadLockedCargoMetadata()) {
  const lockedMetadata = loadLockedMetadata();
  return stdin ? JSON.parse(stdin) : lockedMetadata;
}

async function main() {
  const stdin = await readStdin();
  const metadata = resolveMetadataInput(stdin);
  const policy = JSON.parse(readFileSync(POLICY_URL, "utf8"));
  const diagnostics = checkDependencies(metadata, policy);

  if (diagnostics.length > 0) {
    for (const diagnostic of diagnostics) {
      console.error(diagnostic);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`Dependency policy check passed: ${summarize(metadata)}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
