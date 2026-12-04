# Packaging

Install dependencies before packaging:

```bash
npm ci
```

Build a Linux AppImage on Linux for the current machine architecture:

```bash
npm run build:linux:appimage
```

The AppImage is written under `src-tauri/target/release/bundle/appimage/`. A local Linux build is native to the host machine, so run it on x86_64 Linux for an x86_64 AppImage or on ARM64 Linux for an ARM64 AppImage.

The AppImage includes the GStreamer plugins of the build machine, so that the notification sound plays. The build needs `patchelf` (Debian/Ubuntu: `sudo apt install patchelf`; Fedora: `sudo dnf install patchelf`) and the GStreamer base and good plugins.

The notification sound (`src/assets/sounds/ding.mp3`) and the fonts that Dez ships for ffmpeg's text filters and for the code that runs in Deno (`src-tauri/fonts/`) are stored with [Git LFS](https://git-lfs.com/). Install Git LFS and run `git lfs pull` before you build. Without it, the build stops, because a small text file is in place of each font.

The programs that Dez ships (ffmpeg, ffprobe, and Deno) are not in the repository. `node scripts/fetch-programs.js` downloads the programs of your machine into `src-tauri/binaries/` from the URLs in `src-tauri/binaries/manifest.json`. It takes a file only when the file has the size and the SHA-256 that the manifest names. `npm run tauri` and the build commands on this page run the script first; it downloads nothing when the programs are there. A build with `cargo` alone does not run it: when a program is missing, the build stops and names the command to run. For another build target, add `--target <target triple>`. The ffmpeg of Dez is a build of [dez-ffmpeg](https://github.com/taoeffect/dez-ffmpeg) with more libraries than a plain ffmpeg, such as Rubber Band (the `rubberband` filter) and vid.stab (the `vidstabdetect` and `vidstabtransform` filters).

The libraries that Dez ships for the code that runs in Deno and for the pages of apps (three.js, Chart.js, fft.js, skia-canvas, Wanim with numpy-ts and opentype.js, and Dez's own `dez-media`) are in `src-tauri/libs/`, and the built-in apps (`dez-beats`, `dez-title`, and the others) are in `src-tauri/builtin-apps/`. Both are plain Git files, and `bundle.resources` of `src-tauri/tauri.conf.json` puts both into the bundle. `node scripts/update-libs.js` vendors the libraries: it writes their folders, with Dez's fixes of Wanim (`scripts/wanim-patches.js`), `src-tauri/libs/import_map.json`, and `src-tauri/libs/manifest.json`, which pins each file of a vendored library by its size and SHA-256. One file is not in Git: the native file of skia-canvas (`src-tauri/libs/skia-canvas/lib/skia.node`), which is different for each build target. `scripts/fetch-programs.js` downloads it with the programs, from the pin of the target in `src-tauri/libs/manifest.json`. The build checks each pinned file, and stops when one is missing or changed.

The license texts (`NOTICE.md` and `LICENSES.txt` in `src-tauri/binaries/` and in `src-tauri/binaries/deno/`, the license file of each font source in `src-tauri/fonts/`, the license file of each vendored library in `src-tauri/libs/`, `src-tauri/libs/skia-canvas/NATIVE-LICENSES.txt` for the code in `skia.node`, `src-tauri/libs/wanim/BUNDLED-LICENSES.txt` for the code of MathJax and mhchemparser in the files of Wanim, and `src-tauri/libs/opentype.js/BUNDLED-LICENSES.txt` for the code of tiny-inflate in the file of opentype.js) and the manifests are plain Git files.

Build an Apple Silicon macOS DMG on macOS:

```bash
npm run build:macos:dmg
```

The DMG is written under `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/`. macOS packaging requires macOS and Xcode tooling; it is not supported as a Linux cross-compilation target.

`build:macos:dmg` builds the app with `tauri build --bundles app`. Then `scripts/build-macos-dmg.js` makes the DMG with [dmgbuild](https://github.com/dmgbuild/dmgbuild) from the files in `src-tauri/dmg/`: the window background (`background.svg`, which `sips` draws at build time), the window layout (`settings.py`), "Allow Dez" (`Allow Dez.applescript`, which `osacompile` compiles) and its key icon (`allow-icon.svg`), and `README.txt`. dmgbuild runs in a venv in `node_modules/.cache/dez-dmgbuild/`, with the wheels that `scripts/dmgbuild-requirements.txt` pins by hash. It needs `python3` 3.11 or newer; the `/usr/bin/python3` of macOS is 3.9, so install one (for example `brew install python`). The script first checks the signature of the app, and stops when the app has only the linker's signature (see below).

macOS builds need Xcode 26 or newer (`xcrun actool --version`). `build:macos:dmg` and `build:macos:app` first run `scripts/build-macos-icon.js`, which compiles the app icon `src-tauri/icons/Dez.icon` into `src-tauri/icons/Assets.car`. A bare `tauri build` does not compile it, and fails when that file is missing. If the default Xcode is older, select a newer one with `sudo xcode-select -s <path to Xcode.app>`.

Every macOS build signs the app ad hoc: `bundle.macOS.signingIdentity` is `-` in `src-tauri/tauri.conf.json` (the environment variable `APPLE_SIGNING_IDENTITY` overrides it). Tauri then signs each program in the app again (ffmpeg, ffprobe, and Deno too), with the hardened runtime and the entitlements of `src-tauri/Entitlements.plist`. Deno compiles JavaScript to machine code while it runs, which the hardened runtime allows only with `com.apple.security.cs.allow-jit`. Without it, Deno stops at its start with `Fatal process out of memory: Failed to reserve virtual memory for CodeRange`. Code that draws with skia-canvas (a `js_eval` call or a script app) makes Deno load the native file of the library (`libs/skia-canvas/lib/skia.node`), which has no Team ID: the hardened runtime loads it only with `com.apple.security.cs.disable-library-validation`. That entitlement is not yet tested on macOS. With no signing identity, the app keeps only the signature that the linker put on its binary: it names `dez`, not `com.taoeffect.dez`, and it seals no resources. macOS calls a downloaded copy of such an app "damaged", and gives no way to open it.

To run the native build for the current platform only:

```bash
npm run build:desktop
```

## What Dez needs to run

- Linux: WebKitGTK 2.42 or newer, to build Dez and to run it. Dez calls functions of WebKitGTK 2.42 to set the guards of the app frames (`src-tauri/src/app_frames.rs`). The AppImage includes the WebKitGTK of the build machine, so the build machine must have 2.42 or newer. A build that is not an AppImage uses the WebKitGTK of the system.
- Linux: Landlock, a part of the kernel since Linux 5.13, keeps ffmpeg, ffprobe, and Deno in the Dez folders (`src-tauri/src/confinement.rs`). It must be on: `landlock` is in `/sys/kernel/security/lsm`. Without Landlock, Dez does not run Deno (`js_eval` and script apps give the model an error), and ffmpeg and ffprobe run with only the argument checks of Dez as their guard. Before Linux 6.12, a program that Dez runs can also send a signal to the other programs of the user.
- macOS: the page of an app (a shown app, or a run of a UI app) loads only on macOS 13.3 or newer. Its guard turns off a WebKit feature with an API that an older macOS does not have. The rule of the bundled programs is Seatbelt (`/usr/bin/sandbox-exec`), which is a part of macOS.

## Tagged releases

First set the version in the npm, Tauri, and Cargo files, and commit them. Then push a version tag on that commit to start the desktop release workflow:

```bash
npm run bump-version -- 0.1.0
git commit -m "v0.1.0" package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock
git tag v0.1.0
git push origin HEAD v0.1.0
```

The workflow first checks that the version files hold the tag's version (`npm run bump-version -- --check v0.1.0` runs the same check on your machine). The bundles get their names from `src-tauri/tauri.conf.json`, and the app shows the `package.json` version in About and in the update check, so on a mismatch the workflow stops before any build and makes no release. Then delete the tag (`git tag -d v0.1.0 && git push origin :refs/tags/v0.1.0`), bump and commit, and tag again.

When the check passes, the workflow builds Linux x86_64 and Linux ARM64 AppImages on Ubuntu, builds the Apple Silicon DMG on macOS, writes the release notes, creates the GitHub Release for the tag if needed, and attaches all release assets. Linux downloads are labeled by architecture, for example `Dez_0.1.0_linux_x86_64.AppImage` and `Dez_0.1.0_linux_arm64.AppImage`; ARM users should choose the `arm64` AppImage. The macOS download is `Dez_0.1.0_aarch64.dmg`.

## Installing the macOS app

The macOS DMG is signed ad hoc, and Apple has not notarized it. So macOS blocks the app of a downloaded DMG: "“Dez.app” Not Opened", with the buttons Help and Done, and no Open button.

The window of the DMG shows the way past this, with no password and no Terminal:

1. Double-click "Allow Dez". macOS shows "File Not Opened". Tick "Don’t warn me when opening applications on this disk image", then click Open Anyway. Script Editor shows the note of "Allow Dez"; close it.
2. Drag Dez onto Applications.
3. Open Dez from Applications. It opens with no warning.

"Allow Dez" is a compiled AppleScript with only comments: it does nothing. macOS asks its question for a script document of a disk image, and the checkbox approves the disk image (the quarantine flags of the DMG file change from `0081` to `00c1`). The apps that the user copies from an approved disk image open with no warning. A copy made before step 1 stays blocked: drag it again, and choose Replace. Each new DMG needs step 1 again. Only a disk image has the checkbox: from a ZIP, Open Anyway approves only the script, and the app stays blocked. An unsigned installer package is blocked like the app. This was tested on macOS 27.2, with an administrator account, with DMGs that Brave and Safari downloaded.

`README.txt` in the DMG tells two more ways: Open Anyway in System Settings › Privacy & Security (it needs an administrator password), and Terminal:

```bash
xattr -dr com.apple.quarantine /Applications/Dez.app
```

With Developer ID signing and notarization, macOS would open Dez with no steps.
