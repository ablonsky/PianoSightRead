#!/usr/bin/env python3
"""SemVer release & changelog helper for PianoSightRead.

Bumps versions consistently across:
  - engine/Cargo.toml (+ engine/Cargo.lock)
  - pipeline/pyproject.toml (+ pipeline/uv.lock)
  - frontend/package.json
  - ios-plugin/capacitor-core-midi/package.json

Auto-generates the new version section in CHANGELOG.md from git commits since the
last `v*` tag, runs the full test suite, commits `chore(release): vX.Y.Z`, and creates
an annotated git tag `vX.Y.Z`.

Also supports `--notes-for <version>` so GitHub Actions can extract exact release notes
for a version directly from CHANGELOG.md when publishing a GitHub Release.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CARGO_TOML = ROOT / "engine" / "Cargo.toml"
PYPROJECT_TOML = ROOT / "pipeline" / "pyproject.toml"
PACKAGE_JSON = ROOT / "frontend" / "package.json"
IOS_PLUGIN_JSON = ROOT / "ios-plugin" / "capacitor-core-midi" / "package.json"
CHANGELOG_MD = ROOT / "CHANGELOG.md"

SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")
TOML_VERSION_RE = re.compile(r'(?m)^(version\s*=\s*")(\d+\.\d+\.\d+)(")\s*$')

SECTION_MAP: list[tuple[str, str]] = [
    ("engine", "Core Engine (Rust / WASM)"),
    ("frontend", "Frontend & Practice UI"),
    ("ios", "iPad Native / CoreMIDI"),
    ("pipeline", "Music Pipeline (Python)"),
    ("ci", "CI & Releases"),
    ("docs", "Documentation"),
    ("chore", "Maintenance"),
]


def run(
    cmd: list[str], *, check: bool = True, capture: bool = False
) -> subprocess.CompletedProcess[str]:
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
    ios_data = json.loads(IOS_PLUGIN_JSON.read_text(encoding="utf-8"))

    if not cargo_match:
        raise RuntimeError(f"Could not find version in {CARGO_TOML}")
    if not py_match:
        raise RuntimeError(f"Could not find version in {PYPROJECT_TOML}")

    return {
        "engine": cargo_match.group(2),
        "pipeline": py_match.group(2),
        "frontend": str(pkg_data["version"]),
        "ios_plugin": str(ios_data["version"]),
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


def last_release_tag() -> str | None:
    res = run(["git", "tag", "--list", "v*", "--sort=-version:refname"], capture=True)
    tags = [line.strip() for line in res.stdout.splitlines() if line.strip()]
    return tags[0] if tags else None


def collect_commits_since(prev_tag: str | None) -> list[tuple[str, str]]:
    rev_range = f"{prev_tag}..HEAD" if prev_tag else "HEAD"
    res = run(["git", "log", rev_range, "--pretty=format:%h\t%s"], capture=True)
    commits: list[tuple[str, str]] = []
    for line in res.stdout.splitlines():
        if "\t" not in line:
            continue
        sha, subject = line.split("\t", 1)
        if subject.startswith("chore(release):"):
            continue
        commits.append((sha.strip(), subject.strip()))
    return commits


def format_changelog_section(version: str, commits: list[tuple[str, str]]) -> str:
    today = dt.date.today().isoformat()
    grouped: dict[str, list[str]] = {label: [] for _, label in SECTION_MAP}
    other: list[str] = []

    for sha, subject in commits:
        matched = False
        for prefix, label in SECTION_MAP:
            m = re.match(rf"^{prefix}(?:\([^)]+\))?:\s*(.+)$", subject)
            if m:
                grouped[label].append(f"- {m.group(1)} (`{sha}`)")
                matched = True
                break
        if not matched:
            other.append(f"- {subject} (`{sha}`)")

    lines = [f"## [{version}] - {today}", ""]
    any_entries = False
    for _, label in SECTION_MAP:
        items = grouped[label]
        if items:
            any_entries = True
            lines.append(f"### {label}")
            lines.extend(items)
            lines.append("")
    if other:
        any_entries = True
        lines.append("### Other Changes")
        lines.extend(other)
        lines.append("")

    if not any_entries:
        lines.append("- Maintenance release.")
        lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def update_changelog(version: str, section_md: str) -> None:
    if not CHANGELOG_MD.exists():
        header = (
            "# Changelog\n\n"
            "All notable changes to **PianoSightRead** are documented in this file.\n\n"
            "## [Unreleased]\n\n"
        )
        CHANGELOG_MD.write_text(header + section_md, encoding="utf-8", newline="\n")
        return

    content = CHANGELOG_MD.read_text(encoding="utf-8")
    marker = "## [Unreleased]"
    if marker in content:
        before, after = content.split(marker, 1)
        updated = f"{before}{marker}\n\n{section_md}\n{after.lstrip()}"
    else:
        updated = f"{section_md}\n{content}"
    CHANGELOG_MD.write_text(updated, encoding="utf-8", newline="\n")


def extract_changelog_notes(version: str) -> str:
    clean_ver = version.lstrip("v")
    if not CHANGELOG_MD.exists():
        return f"Release v{clean_ver}\n"
    content = CHANGELOG_MD.read_text(encoding="utf-8")
    pattern = re.compile(
        rf"(?ms)^## \[{re.escape(clean_ver)}\][^\n]*\n(.*?)(?=^## \[|\Z)"
    )
    match = pattern.search(content)
    if not match:
        return f"Release v{clean_ver}\n"
    return match.group(1).strip() + "\n"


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
        description="Cut a SemVer release with CHANGELOG.md updates across all packages."
    )
    parser.add_argument(
        "target",
        nargs="?",
        help="Bump type (patch | minor | major) or explicit SemVer (e.g. 0.2.0)",
    )
    parser.add_argument(
        "--notes-for",
        metavar="VERSION",
        help="Print release notes for VERSION from CHANGELOG.md and exit",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview version bump and changelog section without modifying files or git",
    )
    parser.add_argument(
        "--skip-tests",
        action="store_true",
        help="Skip running the test suite before tagging (not recommended)",
    )
    args = parser.parse_args(argv)

    if args.notes_for:
        print(extract_changelog_notes(args.notes_for), end="")
        return 0

    if not args.target:
        parser.error("Provide a target bump (patch | minor | major | X.Y.Z) or --notes-for.")

    versions = read_versions()
    unique_versions = set(versions.values())
    if len(unique_versions) != 1:
        raise RuntimeError(f"Version mismatch across packages: {versions}")

    current = versions["engine"]
    next_version = compute_next_version(current, args.target)
    tag = f"v{next_version}"
    prev_tag = last_release_tag()
    commits = collect_commits_since(prev_tag)
    changelog_section = format_changelog_section(next_version, commits)

    print(f"Release plan: {current} -> {next_version} (tag: {tag})")
    print("Files to update:")
    print(f"  - {CARGO_TOML.relative_to(ROOT)}")
    print(f"  - {PYPROJECT_TOML.relative_to(ROOT)}")
    print(f"  - {PACKAGE_JSON.relative_to(ROOT)}")
    print(f"  - {IOS_PLUGIN_JSON.relative_to(ROOT)}")
    print(f"  - {CHANGELOG_MD.relative_to(ROOT)}")
    print("\nChangelog preview:")
    print(changelog_section)

    ensure_tag_absent(tag)

    if args.dry_run:
        print("[dry-run] No files modified and no git commit/tag created.")
        return 0

    ensure_clean_git_tree()

    replace_toml_version(CARGO_TOML, next_version)
    replace_toml_version(PYPROJECT_TOML, next_version)
    replace_package_json_version(PACKAGE_JSON, next_version)
    replace_package_json_version(IOS_PLUGIN_JSON, next_version)
    update_changelog(next_version, changelog_section)

    # Refresh lockfiles so Cargo.lock and uv.lock reflect the new versions
    run(["cargo", "check", "--manifest-path", "engine/Cargo.toml", "--quiet"])
    run(["uv", "lock", "--directory", "pipeline"])

    if not args.skip_tests:
        print("Running full test suite before tagging...")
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
            "ios-plugin/capacitor-core-midi/package.json",
            "CHANGELOG.md",
        ]
    )
    run(["git", "commit", "-m", f"chore(release): {tag}"])
    run(["git", "tag", "-a", tag, "-m", f"Release {tag}"])

    print(f"\nCreated release commit and tag {tag}!")
    print("Publish and trigger GitHub Release + iPad .ipa build with:")
    print("  git push origin main --follow-tags")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"Release aborted: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
