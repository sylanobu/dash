# Unsigned .ipa via GitHub Actions (SideStore)

Builds the Muse Dash RN app into an unsigned .ipa on a GitHub-hosted Mac,
so it can be installed with SideStore. No EAS Build, no Apple Developer
account, no certificates and no provisioning profiles are involved.

## How it works

Workflow file: `.github/workflows/ios-unsigned.yml`

1. Runs on `macos-26` (GitHub-hosted, Apple Silicon).
2. Sets up Node.js 22 (Expo SDK 58 needs Node 22.13+).
3. Selects Xcode: newest installed Xcode 27 if the image carries one,
   otherwise the image default (Xcode 26.6 on macos-26), which meets the
   SDK 58 minimum of Xcode 26.4. The exact version is printed in the log.
4. `npm ci`, then `npx expo prebuild --platform ios --non-interactive --clean`
   generates the native iOS project from app.json (ios/ is gitignored, so
   this step is required on every run). No Expo login is needed.
5. `pod install`, then `xcodebuild` builds the Release .app for a generic
   iOS device with all code signing disabled
   (CODE_SIGNING_ALLOWED=NO, CODE_SIGNING_REQUIRED=NO,
   CODE_SIGN_IDENTITY="").
6. The .app is zipped as Payload/*.app into `MuseDash.ipa` with ditto
   (preserves symlinks inside the bundle) and uploaded as the workflow
   artifact `muse-dash-unsigned-ipa` (kept 30 days).

Triggers: push to `main`, or manual run from the Actions tab
(workflow_dispatch).

## What the user still has to do

1. Create a GitHub account (if none yet) and a new repository for this
   project. Public or private both work; public repos get effectively
   free macOS Actions minutes, private repos have a small free quota
   with macOS billed at 10x the Linux rate, so public is the cheaper
   choice. The source contains no secrets (all credentials live in the
   Cloudflare Worker), so publishing it is low-risk.
2. Push this project to the repo. Note: the local git branch here is
   currently `master` with changes staged but not yet committed. Either
   commit and rename the branch to `main` (`git branch -M main`) before
   pushing, or change the workflow trigger from `main` to `master`.
   `workflow_dispatch` works from any branch regardless.
3. Open the repo on GitHub, go to Actions, pick the latest
   "iOS unsigned .ipa (SideStore)" run, download the
   `muse-dash-unsigned-ipa` artifact, unzip it to get `MuseDash.ipa`.
4. Install with SideStore: sign in to SideStore with the user's Apple ID
   (SideStore signs the unsigned .ipa on-device with a free Apple ID),
   then install the .ipa. The first install and the SideStore Apple ID
   sign-in are both the user's own steps.
5. After every app change, push to `main` (or re-run manually) and repeat
   steps 3-4. Expo Go / EAS Update remains the fast way to test changes;
   this route is only for the real installable app.

## Known limits

- The .ipa is UNSIGNED. It cannot be installed directly on an iPhone;
  SideStore (or another sideloading tool) must sign it on install, and a
  free Apple ID signature lasts 7 days, so the app needs re-signing
  (SideStore can refresh it automatically over Wi-Fi when set up).
- This workflow has never run on a real GitHub runner yet. The YAML,
  step syntax and shell snippets are validated locally, but the first
  run is the real test. Likely first-run failure points, if any:
  the generated Xcode scheme name (expected `MuseDash`, verified by the
  "Show workspace and schemes" step), a CocoaPods install hiccup, or
  an Xcode version difference on the runner image. The workflow log
  will show which step failed.
- If GitHub later adds Xcode 27 to the `macos-26` image, the workflow
  picks it up automatically. The alternative is to change `runs-on` to
  the preview label `xcode-27`, which pins Xcode 27.1 but is a preview
  image and may change without notice.
- No EAS involvement: `eas.json` and the EAS Update flow are untouched.
  OTA updates (Expo Go preview) keep working as before.
