#!/usr/bin/env python3
"""SemVer release helper for PianoSightRead.

Bumps versions consistently across:
  - engine/Cargo.toml (and Cargo.lock)
  - pipeline/pyproject.toml (and uv.lock)
  - frontend/package.json

Creates a clean release commit (`chore(release): vX.Y.Z`) and annotated git tag (`vX.Y.Z`).
Does NOT push automatically so you can inspect before running `git push origin main --follow-tags`.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CARGO_TOML = ROOT / "engine" / "Cargo.toml"
PYPROJECT_TOML = ROOT / "pipeline" / "pyproject.toml"
PACKAGE_JSON = ROOT / "frontend" / "package.json"

SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")
TOML_VERSION_RE = re.compile(r'(?m)^(version\s*=\s*")(\d+\.\d+\.\d+)(")\s*$')


def run(cmd: list[str], *, check: bool = True, capture: bool = False) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        cwd=ROOT,
        check=check,
        text=True,
        capture_output=capture,
    )


def read_versions() -> dict[str, str]:
    cargo_match = TOML_VERSION_RE.search(CARGO_TOML.read_text(encoding="utf-8"))
    py_match = TOML_VERSION_RE.search(PYPROJECT_TOML.read_text(encoding="utf-8"))
    pkg_data = json.loads(PACKAGE_JSON.read_text(encoding="utf-8"))

    if not cargo_match:
        raise RuntimeError(f"Could not find version in {CARGO_TOML}")
    if not py_match:
        raise RuntimeError(f"Could not find version in {PYPROJECT_TOML}")

    return {
        "engine": cargo_match.group(2),
        "pipeline": py_match.group(2),
        "frontend": str(pkg_data["version"]),
    }


def compute_next_version(current: str, target: str) -> str:
    match = SEMVER_RE.match(current)
    if not match:
        raise ValueError(f"Current version '{current}' is not valid SemVer (X.Y.Z)")
    major, minor, patch = (int(g) for g in match.groups())

    if target == "patch":
        return f"{major}.{minor}.{patch + 1}"
    if target == "minor":
        return f"{major}.{minor + 1}.0"
    if target == "major":
        return f"{major + 1}.0.0"

    cleaned = target.lstrip("v")
    if not SEMVER_RE.match(cleaned):
        raise ValueError(f"Target version '{target}' must be patch, minor, major, or X.Y.Z")
    if cleaned == current:
        raise ValueError(f"Target version '{cleaned}' matches current version '{current}'")
    return cleaned


def ensure_clean_git_tree() -> None:
    res = run(["git", "status", "--porcelain"], capture=True)
    if res.stdout.strip():
        raise RuntimeError(
            "Working tree has uncommitted changes. Commit or stash them before cutting a release:\n"
            + res.stdout
        )


def ensure_tag_absent(tag: str) -> None:
    res = run(["git", "tag", "--list", tag], capture=True)
    if res.stdout.strip() == tag:
        raise RuntimeError(f"Git tag '{tag}' already exists.")


def replace_toml_version(path: Path, new_version: str) -> None:
    content = path.read_text(encoding="utf-8")
    updated, count = TOML_VERSION_RE.subn(rf"\g<1>{new_version}\g<3>", content, count=1)
    if count != 1:
        raise RuntimeError(f"Failed to update version in {path}")
    path.write_text(updated, encoding="utf-8", newline="\n")


def replace_package_json_version(path: Path, new_version: str) -> None:
    content = path.read_text(encoding="utf-8")
    updated, count = re.subn(
        r'("version"\s*:\s*")\d+\.\d+\.\d+(")',
        rf"\g<1>{new_version}\g<2>",
        content,
        count=1,
    )
    if count != 1:
        raise RuntimeError(f"Failed to update version in {path}")
    path.write_text(updated, encoding="utf-8", newline="\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Cut a SemVer release across engine/, pipeline/, and frontend/."
    )
    parser.add_argument(
        "target",
        help="Bump type (patch | minor | major) or explicit SemVer (e.g. 0.2.0)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview version changes and tag without modifying files or git",
    )
    parser.add_argument(
        "--skip-tests",
        action="store_true",
        help="Skip running the test suite before tagging (not recommended)",
    )
    args = parser.parse_args(argv)

    versions = read_versions()
    unique_versions = set(versions.values())
    if len(unique_versions) != 1:
        raise RuntimeError(f"Version mismatch across packages: {versions}")

    current = versions["engine"]
    next_version = compute_next_version(current, args.target)
    tag = f"v{next_version}"

    print(f"Release plan: {current} -> {next_version} (tag: {tag})")
    print("Files to update:")
    print(f"  - {CARGO_TOML.relative_to(ROOT)}")
    print(f"  - {PYPROJECT_TOML.relative_to(ROOT)}")
    print(f"  - {PACKAGE_JSON.relative_to(ROOT)}")

    ensure_tag_absent(tag)

    if args.dry_run:
        print("\n[dry-run] No files modified and no git commit/tag created.")
        return 0

    ensure_clean_git_tree()

    replace_toml_version(CARGO_TOML, next_version)
    replace_toml_version(PYPROJECT_TOML, next_version)
    replace_package_json_version(PACKAGE_JSON, next_version)

    # Refresh lockfiles so Cargo.lock and uv.lock reflect the new crate/package version
    run(["cargo", "check", "--manifest-path", "engine/Cargo.toml", "--quiet"])
    run(["uv", "lock", "--directory", "pipeline"])

    if not args.skip_tests:
        print("\nRunning full test suite before tagging...")
        run(["cargo", "fmt", "--manifest-path", "engine/Cargo.toml", "--", "--check"])
        run(
            [
                "cargo",
                "clippy",
                "--manifest-path",
                "engine/Cargo.toml",
                "--all-targets",
                "--",
                "-D",
                "warnings",
            ]
        )
        run(["cargo", "test", "--manifest-path", "engine/Cargo.toml"])
        run(
            [
                "wasm-pack",
                "build",
                "engine",
                "--target",
                "web",
                "--out-dir",
                "../frontend/src/wasm-pkg",
                "--no-opt",
            ]
        )
        run(["uv", "run", "--directory", "pipeline", "ruff", "check", "."])
        run(["uv", "run", "--directory", "pipeline", "pytest"])
        run(["pnpm", "--dir", "frontend", "typecheck"])
        run(["pnpm", "--dir", "frontend", "test"])
        run(["pnpm", "--dir", "frontend", "test:bdd"])

    run(
        [
            "git",
            "add",
            "engine/Cargo.toml",
            "engine/Cargo.lock",
            "pipeline/pyproject.toml",
            "pipeline/uv.lock",
            "frontend/package.json",
        ]
    )
    run(["git", "commit", "-m", f"chore(release): {tag}"])
    run(["git", "tag", "-a", tag, "-m", f"Release {tag}"])

    print(f"\nCreated release commit and tag {tag}!")
    print("Review with `git show --stat`, then publish with:")
    print("  git push origin main --follow-tags")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"Release aborted: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
