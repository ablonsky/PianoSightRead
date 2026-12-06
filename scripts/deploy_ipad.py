#!/usr/bin/env python3
"""Interactive single-command USB iPad deployer for PianoSightRead.

Uses the portable open-source `plumesign` CLI (from claration/impactor) stored strictly
inside `.tools/` (gitignored) — zero installers and zero background daemons on Windows.

Flow:
  1. Ensure `.tools/plumesign.exe` exists (downloads portable binary if missing).
  2. Resolve the `.ipa` (uses `--ipa`, or downloads latest / `--tag` from GitHub Releases).
  3. Detect USB-connected iPad + Apple `usbmuxd` (port 27015) with an interactive retry loop.
  4. Ensure an Apple ID is logged in via `plumesign account list` / `account login`.
  5. Run `plumesign sign --package <ipa> --apple-id --register-and-install`.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import socket
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = ROOT / ".tools"
RELEASES_CACHE_DIR = TOOLS_DIR / "releases"
APP_REPO = "ablonsky/PianoSightRead"
IMPACTOR_REPO = "claration/impactor"


def github_json(url: str) -> dict[str, object]:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": "PianoSightRead-Deploy",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def download_file(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "PianoSightRead-Deploy"})
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(req, timeout=120) as resp, tmp.open("wb") as out:
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            out.write(chunk)
    tmp.replace(dest)


def expected_plumesign_asset_name() -> tuple[str, str]:
    system = platform.system().lower()
    machine = platform.machine().lower()
    if system == "windows":
        if "arm" in machine or "aarch64" in machine:
            return "plumesign-windows-arm64.exe", "plumesign.exe"
        return "plumesign-windows-x86_64.exe", "plumesign.exe"
    if system == "darwin":
        return "plumesign-macos-universal", "plumesign"
    if "arm" in machine or "aarch64" in machine:
        return "plumesign-linux-aarch64", "plumesign"
    return "plumesign-linux-x86_64", "plumesign"


def ensure_plumesign() -> Path:
    asset_name, local_name = expected_plumesign_asset_name()
    binary_path = TOOLS_DIR / local_name
    if binary_path.exists():
        return binary_path

    print(f"Downloading portable {asset_name} into .tools/ (no system install)...")
    release = github_json(f"https://api.github.com/repos/{IMPACTOR_REPO}/releases/latest")
    assets = release.get("assets", [])
    if not isinstance(assets, list):
        raise TypeError("Unexpected GitHub API response for claration/impactor")

    download_url: str | None = None
    for item in assets:
        if isinstance(item, dict) and item.get("name") == asset_name:
            raw_url = item.get("browser_download_url")
            if isinstance(raw_url, str):
                download_url = raw_url
            break

    if not download_url:
        raise RuntimeError(f"Could not find {asset_name} in {IMPACTOR_REPO} latest release")

    download_file(download_url, binary_path)
    if platform.system().lower() != "windows":
        os.chmod(binary_path, 0o755)
    print(f"Saved portable CLI: {binary_path.relative_to(ROOT)}")
    return binary_path


def resolve_ipa(explicit_ipa: str | None, tag: str | None) -> Path:
    if explicit_ipa:
        p = Path(explicit_ipa).expanduser().resolve()
        if not p.exists():
            raise FileNotFoundError(f"Specified IPA does not exist: {p}")
        return p

    endpoint = (
        f"https://api.github.com/repos/{APP_REPO}/releases/tags/{tag}"
        if tag
        else f"https://api.github.com/repos/{APP_REPO}/releases/latest"
    )
    print(f"Checking GitHub Releases ({tag or 'latest'}) for PianoSightRead .ipa...")
    try:
        release = github_json(endpoint)
    except urllib.error.HTTPError as exc:
        raise RuntimeError(
            f"Could not fetch GitHub Release ({exc.code}). "
            "Verify a release exists or pass --ipa path/to/PianoSightRead.ipa."
        ) from exc

    assets = release.get("assets", [])
    ipa_asset = None
    if isinstance(assets, list):
        for item in assets:
            if isinstance(item, dict) and str(item.get("name", "")).endswith(".ipa"):
                ipa_asset = item
                break

    if not ipa_asset:
        raise RuntimeError(
            f"Release {release.get('tag_name')} has no .ipa asset yet. "
            "Wait for the 'Build iPad IPA & Publish Release' workflow to finish."
        )

    ipa_name = str(ipa_asset["name"])
    ipa_url = str(ipa_asset["browser_download_url"])
    expected_size = int(ipa_asset.get("size", 0))
    cached = RELEASES_CACHE_DIR / ipa_name

    if cached.exists() and (expected_size == 0 or cached.stat().st_size == expected_size):
        print(f"Using cached IPA: {cached.relative_to(ROOT)}")
        return cached

    print(f"Downloading {ipa_name} ({expected_size / 1024 / 1024:.2f} MB)...")
    download_file(ipa_url, cached)
    print(f"Downloaded to {cached.relative_to(ROOT)}")
    return cached


def detect_windows_usb_ios_devices() -> list[str]:
    if platform.system().lower() != "windows":
        return []
    ps_cmd = (
        "Get-PnpDevice -Status OK -ErrorAction SilentlyContinue "
        "| Where-Object { $_.FriendlyName -match 'Apple iPad|Apple iPhone|Apple Mobile Device USB' } "
        "| Select-Object -ExpandProperty FriendlyName"
    )
    res = subprocess.run(
        ["powershell", "-NoProfile", "-Command", ps_cmd],
        capture_output=True,
        text=True,
        check=False,
    )
    if res.returncode != 0:
        return []
    return [line.strip() for line in res.stdout.splitlines() if line.strip()]


def is_usbmuxd_reachable() -> bool:
    """Return True if Apple's local usbmuxd daemon (port 27015 on Windows) is listening."""
    if platform.system().lower() != "windows":
        return Path("/var/run/usbmuxd").exists()
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.8)
        return sock.connect_ex(("127.0.0.1", 27015)) == 0


def interactive_device_preflight(*, check_only: bool) -> bool:
    """Verify iPad USB connection + Apple usbmuxd; prompt interactively if missing."""
    while True:
        usb_devices = detect_windows_usb_ios_devices()
        usbmux_ok = is_usbmuxd_reachable()

        if usb_devices and usbmux_ok:
            print(f"iPad detected via USB ({', '.join(usb_devices)}) and Apple usbmuxd is ready.")
            return True

        print("\n--- iPad Connection Check ---")
        if not usb_devices:
            print("  [!] No USB iPad/iPhone detected by Windows.")
            print("      1. Connect your iPad to this PC with a USB data cable.")
            print("      2. Unlock the iPad and tap 'Trust This Computer' if prompted.")
        else:
            print(f"  [OK] USB device found: {', '.join(usb_devices)}")

        if not usbmux_ok:
            print("  [!] Apple USB device service (usbmuxd on port 27015) is not running.")
            print("      Install/open Apple's official Microsoft Store app 'Apple Devices':")
            print("        winget install --id 9NP83LWLPZ9K --source msstore")
            print("      (Opening 'Apple Devices' starts Apple's official USB driver service.)")
        else:
            print("  [OK] Apple usbmuxd service is running.")

        if check_only:
            return False

        if not sys.stdin.isatty():
            print("Non-interactive terminal detected; aborting deploy.")
            return False

        choice = input("\nPress [Enter] to retry, [c] to continue anyway, or [q] to quit: ").strip().lower()
        if choice == "q":
            return False
        if choice == "c":
            return True


def ensure_apple_account(plumesign: Path, *, check_only: bool) -> bool:
    res = subprocess.run(
        [str(plumesign), "account", "list"],
        capture_output=True,
        text=True,
        check=False,
    )
    combined = (res.stdout + "\n" + res.stderr).lower()
    has_account = res.returncode == 0 and "no accounts found" not in combined

    if has_account:
        print("Apple ID session found in plumesign.")
        return True

    print("\nNo Apple ID is currently logged into plumesign.")
    if check_only:
        print("Run `make deploy` when ready to sign in with your free Apple ID.")
        return False

    if not sys.stdin.isatty():
        print("Non-interactive terminal; run `.tools\\plumesign.exe account login -u <email>` first.")
        return False

    email = input("Enter your Apple ID email (or leave blank to cancel): ").strip()
    if not email:
        return False

    print("Launching `plumesign account login` (will prompt securely for password & 2FA)...")
    login = subprocess.run([str(plumesign), "account", "login", "-u", email], check=False)
    return login.returncode == 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Sign and deploy PianoSightRead .ipa to a USB-connected iPad."
    )
    parser.add_argument(
        "--ipa",
        help="Path to a local .ipa file (defaults to downloading latest GitHub Release)",
    )
    parser.add_argument(
        "--tag",
        help="Specific GitHub Release tag to deploy (e.g. v0.1.0)",
    )
    parser.add_argument(
        "--udid",
        help="Optional target iPad UDID (plumesign prompts interactively if omitted)",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Check portable tool, latest .ipa, USB iPad, and Apple ID status without installing",
    )
    args = parser.parse_args(argv)

    plumesign = ensure_plumesign()
    ipa_path = resolve_ipa(args.ipa, args.tag)

    device_ok = interactive_device_preflight(check_only=args.check)
    account_ok = ensure_apple_account(plumesign, check_only=args.check)

    if args.check:
        print("\nPreflight summary:")
        print(f"  CLI tool : {plumesign.relative_to(ROOT)}")
        print(f"  IPA file : {ipa_path.relative_to(ROOT)}")
        print(f"  iPad USB : {'READY' if device_ok else 'NEEDS ATTENTION'}")
        print(f"  Apple ID : {'LOGGED IN' if account_ok else 'NOT LOGGED IN'}")
        return 0

    if not device_ok or not account_ok:
        print("Deploy cancelled.")
        return 1

    cmd = [
        str(plumesign),
        "sign",
        "--package",
        str(ipa_path),
        "--apple-id",
        "--register-and-install",
    ]
    if args.udid:
        cmd.extend(["--udid", args.udid])

    print(f"\nSigning and installing {ipa_path.name} onto your iPad...")
    result = subprocess.run(cmd, check=False)
    if result.returncode != 0:
        print("\nDeployment failed. Common checks:")
        print("  - Unlock your iPad and ensure it trusts this PC.")
        print("  - Enable Developer Mode on iPad: Settings -> Privacy & Security -> Developer Mode.")
        return result.returncode

    print("\nPianoSightRead installed on your iPad!")
    print("First-time iPad launch reminder:")
    print("  1. On iPad: Settings -> General -> VPN & Device Management -> Trust your Apple ID.")
    print("  2. Open PianoSightRead -> Settings & MIDI -> Connect Bluetooth MIDI Piano.")
    print("  (With a free Apple ID, re-run `make deploy` every 7 days to refresh the signature.)")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"Deploy error: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
