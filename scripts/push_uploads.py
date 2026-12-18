#!/usr/bin/env python3
"""Push personal MusicXML files over USB into PianoSightRead's iPad `Documents/Imports/` inbox.

Uses Apple's standard File Sharing (House Arrest / AFC) via `pymobiledevice3` (automatically
invoked via `uvx` if not globally installed) so scores stay 100% outside git, `corpus.db`,
and the distributable `.ipa`, while flowing through the EXACT SAME on-device `parseUserMusicXmlFile`
validator and sanitizer as GUI uploads when PianoSightRead opens (or when you tap
"Sync iPad Imports/ Folder").

Usage:
    python scripts/push_uploads.py
    python scripts/push_uploads.py --dir pipeline/local_custom/uploads
    python scripts/push_uploads.py --dry-run
    make push-uploads
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_UPLOADS_DIR = ROOT / "pipeline" / "local_custom" / "uploads"
DEFAULT_BUNDLE_MATCH = "pianosightread"
ALLOWED_EXTS = {".mxl", ".musicxml", ".xml"}
MAX_FILE_BYTES = 4 * 1024 * 1024  # Match frontend MAX_RAW_UPLOAD_BYTES (4 MB)


def resolve_pmd3_command() -> list[str]:
    """Return the CLI prefix for pymobiledevice3 (local binary or portable uvx)."""
    if shutil.which("pymobiledevice3"):
        return ["pymobiledevice3"]
    if shutil.which("uvx"):
        return ["uvx", "--from", "pymobiledevice3", "pymobiledevice3"]
    raise RuntimeError(
        "Neither `pymobiledevice3` nor `uvx` was found on PATH. "
        "Install `uv` (recommended) or run `pip install pymobiledevice3`."
    )


def collect_upload_files(source_dir: Path) -> list[tuple[Path, str]]:
    """Collect valid MusicXML files (top-level or 1 category subfolder deep) with remote inbox paths."""
    if not source_dir.exists():
        return []

    found: list[tuple[Path, str]] = []
    for path in sorted(source_dir.rglob("*")):
        if not path.is_file():
            continue
        if path.name.startswith(".") or path.suffix.lower() not in ALLOWED_EXTS:
            continue
        rel = path.relative_to(source_dir)
        parts = rel.parts
        if len(parts) == 1:
            remote_path = f"Imports/{parts[0]}"
        else:
            # Preserve first subfolder as category/era (e.g. Broadway/, Christmas/, SightReading/)
            category = parts[0].strip()
            remote_path = f"Imports/{category}/{path.name}"
        found.append((path, remote_path))
    return found


def detect_bundle_id(pmd3: list[str], *, udid: str | None, match: str) -> str:
    """Auto-discover the installed PianoSightRead bundle ID on the USB-connected iPad."""
    cmd = [*pmd3, "apps", "list", "--type", "User"]
    if udid:
        cmd.extend(["--udid", udid])

    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout).strip()
        raise RuntimeError(
            f"Could not list apps on USB iPad (is it unlocked and trusted?):\n{err}"
        )

    try:
        apps = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"Unexpected output from pymobiledevice3 apps list:\n{proc.stdout}") from exc

    if isinstance(apps, dict):
        matches = [bid for bid in apps if match.lower() in bid.lower()]
        if matches:
            return min(matches)

    raise RuntimeError(
        f"Could not find an installed app matching '{match}' on the connected iPad. "
        "Install PianoSightRead first (`make deploy`) or pass --bundle-id explicitly."
    )


def run_afc(
    pmd3: list[str],
    bundle_id: str,
    afc_args: list[str],
    *,
    udid: str | None,
    ignore_error: bool = False,
) -> subprocess.CompletedProcess[str]:
    cmd = [*pmd3, "apps", "afc", bundle_id, "--documents"]
    if udid:
        cmd.extend(["--udid", udid])
    cmd.extend(afc_args)
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0 and not ignore_error:
        detail = (proc.stderr or proc.stdout).strip()
        raise RuntimeError(f"AFC command failed ({' '.join(afc_args)}):\n{detail}")
    return proc


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Push local MusicXML files to a USB-connected iPad's PianoSightRead Documents/Imports/ folder.",
    )
    parser.add_argument(
        "--dir",
        type=Path,
        default=DEFAULT_UPLOADS_DIR,
        help=f"Local folder of MusicXML files (default: {DEFAULT_UPLOADS_DIR.relative_to(ROOT)})",
    )
    parser.add_argument(
        "--bundle-id",
        default=None,
        help="Explicit iOS bundle ID (auto-detected by matching 'pianosightread' if omitted)",
    )
    parser.add_argument(
        "--udid",
        default=None,
        help="Optional iPad UDID if multiple iOS devices are attached",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview files that would be pushed without touching the iPad",
    )
    args = parser.parse_args(argv)

    source_dir: Path = args.dir.expanduser().resolve()
    if not source_dir.exists():
        source_dir.mkdir(parents=True, exist_ok=True)
        print(f"Created empty uploads folder: {source_dir}")
        print(
            "Drop your .mxl / .musicxml / .xml files into category subfolders like:\n"
            f"  {source_dir / 'Broadway'}\n"
            f"  {source_dir / 'Christmas'}\n"
            f"  {source_dir / 'SightReading'}\n"
            "Then re-run `make push-uploads`."
        )
        return 0

    items = collect_upload_files(source_dir)
    if not items:
        print(f"No .mxl / .musicxml / .xml files found under {source_dir}.")
        return 0

    # Pre-check size limit before touching USB
    valid_items: list[tuple[Path, str]] = []
    for local_path, remote_path in items:
        size = local_path.stat().st_size
        if size == 0 or size > MAX_FILE_BYTES:
            print(
                f"  SKIP {local_path.name} ({size / 1024:.1f} KB — must be 1 B to 4 MB)",
                file=sys.stderr,
            )
            continue
        valid_items.append((local_path, remote_path))

    if not valid_items:
        print("No valid files to push.")
        return 1

    print(f"Found {len(valid_items)} MusicXML file(s) in {source_dir}:")
    for local_path, remote_path in valid_items:
        print(f"  {local_path.relative_to(source_dir)}  ->  Documents/{remote_path}")

    if args.dry_run:
        print("\n[dry-run] No files transferred.")
        return 0

    pmd3 = resolve_pmd3_command()
    bundle_id = args.bundle_id or detect_bundle_id(
        pmd3, udid=args.udid, match=DEFAULT_BUNDLE_MATCH
    )
    print(f"\nConnected iPad app bundle: {bundle_id}")

    # Ensure Imports/ and category subfolders exist inside Documents/
    dirs_to_create = {"Imports"}
    for _, remote_path in valid_items:
        parts = remote_path.split("/")
        if len(parts) >= 3:
            dirs_to_create.add(f"{parts[0]}/{parts[1]}")

    for remote_dir in sorted(dirs_to_create):
        run_afc(pmd3, bundle_id, ["mkdir", remote_dir], udid=args.udid, ignore_error=True)

    pushed = 0
    for local_path, remote_path in valid_items:
        run_afc(pmd3, bundle_id, ["push", str(local_path), remote_path], udid=args.udid)
        pushed += 1
        print(f"  Pushed [{pushed}/{len(valid_items)}] Documents/{remote_path}")

    print(
        f"\nDone! Pushed {pushed} file(s) into iPad Documents/Imports/.\n"
        "Open PianoSightRead on your iPad (or tap '+ Import MusicXML -> Sync iPad Imports/ Folder') "
        "to validate and import them into My Uploads."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
