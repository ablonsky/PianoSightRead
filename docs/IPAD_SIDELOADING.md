# iPad Build & Zero-Cost Sideloading Guide

This guide explains how to compile **PianoSightRead** into an iPad `.ipa` from Windows at **$0 cost** (using free GitHub Actions macOS runners for public repos) and install it onto your iPad with a free Apple ID.

---

## Step 1: Cut a Release & Download the `.ipa` from GitHub Releases (Free)

### Option A: Tagged SemVer Release (Recommended — 1-Tap Download on iPad!)
1. From Windows PowerShell, cut a SemVer release (runs all tests, updates `CHANGELOG.md`, bumps versions, and tags `vX.Y.Z`):
   ```powershell
   make patch          # or: make minor-release / make major-release
   git push origin main --follow-tags
   ```
2. Wait ~4–6 minutes for the `Build iPad IPA & Publish Release` workflow to finish.
3. Open **https://github.com/ablonsky/PianoSightRead/releases** right in Safari on your iPad and tap **`PianoSightRead-vX.Y.Z.ipa`** to download!

### Option B: Ad-Hoc Manual Build
1. Open your GitHub repository → **Actions** tab → **Build iPad IPA & Publish Release**.
2. Click **Run workflow** (check **Publish or update a GitHub Release** if you want it posted to the Releases tab too).
3. Download the `.ipa` from the Releases page or the workflow's Artifacts section.

---

## Step 2: Deploy to Your iPad Over USB (`make deploy` — Zero Background Software!)

PianoSightRead includes a single-command deployer (`scripts/deploy_ipad.py`) powered by the open-source portable Rust CLI **`plumesign`** (from `claration/impactor`), stored strictly inside `.tools/` (gitignored) with **zero Windows installers or background services**.

### One-Time Prerequisite (Official Apple USB Driver)
Install Apple's official **Apple Devices** app from the Microsoft Store so Windows runs Apple's `usbmuxd` USB service:
```powershell
winget install --id 9NP83LWLPZ9K --source msstore
```
*(Open **Apple Devices** once after plugging in your iPad and tap **Trust** on the iPad screen.)*

### Deploy in One Command
Plug your iPad into Windows via USB, unlock it, and run:
```powershell
make deploy
```
What `make deploy` does automatically:
1. Downloads portable `.tools/plumesign.exe` if not already present.
2. Downloads the latest `PianoSightRead-vX.Y.Z.ipa` from GitHub Releases (or use `make deploy TAG=v0.1.0` / `make deploy IPA=path/to/app.ipa`).
3. Checks that your iPad is detected via USB and Apple `usbmuxd` is running—if not, prompts interactively to plug in / unlock / retry!
4. Logs in with your free Apple ID on first run, signs the `.ipa`, and installs **PianoSightRead** directly onto your iPad.
5. On first install, open iPad **Settings → General → VPN & Device Management** to trust your Apple ID (and enable **Privacy & Security → Developer Mode** if prompted).

*(Run `make deploy-check` anytime to check USB/driver/release status without installing. With a free Apple ID, simply plug in and run `make deploy` again every 7 days to refresh the signature.)*

### Alternative: SideStore (Optional Wi-Fi Auto-Refresh on iPad)
If you ever prefer Wi-Fi auto-refresh directly on the iPad without plugging in every 7 days, you can install **SideStore** ([sidestore.io](https://sidestore.io)) and import `PianoSightRead-vX.Y.Z.ipa` directly from GitHub Releases in iPad Safari.

---

## Step 3: Connecting Your Bluetooth MIDI Piano on iPad

1. Turn on your digital piano and enable its Bluetooth MIDI mode.
2. Open **PianoSightRead** on your iPad.
3. Tap **Settings & MIDI** → **Connect Bluetooth MIDI Piano**.
4. Approve the iPadOS Bluetooth permission prompt when asked.
5. Apple's native **Bluetooth MIDI Devices** sheet appears—tap your digital piano until it shows **Connected**, then tap **Done**.
6. Press a few keys on your piano: you'll see the live **Last Key** indicator (e.g. `C4 (vel 78)`) confirming MIDI events are flowing through native `CoreMIDI` → Rust WASM!

---

## Hardware Verification Checklist (First Run on iPad)

- [ ] App launches cleanly in landscape and portrait with no clipping.
- [ ] **Settings & MIDI → Connect Bluetooth MIDI Piano** discovers and connects to your piano.
- [ ] Enable **Airplane Mode** (keep Bluetooth ON) → play a full rated sight-reading attempt → verify score renders, count-in clicks play audibly, green/amber/red Review displays, and rating updates.
- [ ] Force-quit and reopen the app → verify your updated rating, skills, and attempt history persist from `Documents/user.db`.
- [ ] Verify screen stays awake while practicing without dimming mid-piece.
