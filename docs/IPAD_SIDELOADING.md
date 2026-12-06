# iPad Build & Zero-Cost Sideloading Guide

This guide explains how to compile **PianoSightRead** into an iPad `.ipa` from Windows at **$0 cost** (using free GitHub Actions macOS runners for public repos) and install it onto your iPad with a free Apple ID.

---

## Step 1: Build the `.ipa` on GitHub Actions (Free)

1. Open your GitHub repository → **Actions** tab → **Build iPad IPA (Unsigned for Sideloading)**.
2. Click **Run workflow** (or push a SemVer tag via `make release-patch` + `git push origin main --follow-tags`).
3. Wait ~4–6 minutes for the `macos-latest` runner to compile Rust WASM, build the React frontend, sync Capacitor iOS with our Swift `CoreMidi` plugin, and zip `PianoSightRead-vX.Y.Z.ipa`.
4. Download the `.ipa` artifact from the completed workflow run.

---

## Step 2: Sideload onto Your iPad ($0 with a Free Apple ID)

### Recommended: SideStore (Wi-Fi Auto-Refresh Directly on iPad)
Free Apple ID sideloaded apps expire after 7 days unless refreshed. **SideStore** lets your iPad refresh the signature over Wi-Fi without needing to plug into Windows every week:
1. Perform the one-time SideStore installation onto your iPad from Windows using AltServer + your free Apple ID (follow [sidestore.io](https://sidestore.io) setup).
2. Download `PianoSightRead-vX.Y.Z.ipa` directly on your iPad (Safari → Files app) or transfer it via iCloud/USB.
3. Open **SideStore** → tap **`+`** → select `PianoSightRead-vX.Y.Z.ipa`.
4. On iPadOS, go to **Settings → General → VPN & Device Management** and trust your Apple ID developer profile (and enable **Developer Mode** under Privacy & Security if prompted on iPadOS 16+).
5. SideStore will keep PianoSightRead refreshed automatically over Wi-Fi!

### Alternative: Sideloadly / AltStore (from Windows)
- **Sideloadly (Windows):** Plug your iPad into Windows via USB, drag `PianoSightRead-vX.Y.Z.ipa` into Sideloadly, enter your free Apple ID, and click **Start**.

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
