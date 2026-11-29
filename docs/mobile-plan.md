# Native phone and tablet apps: plan

Status: plan, 2026-11-29. E, F, and M1 are under way. Nothing else is built yet.

## What changes

Linker-Edit gets two native mobile apps that share one Kotlin core:

- `apps/apple`: today's SwiftUI iPad app (`apps/ipad`), made universal so it runs on iPhone too. It gets the iPadOS 26 menu bar, keyboard shortcuts, and context menus.
- `apps/android`: a new Jetpack Compose app for Android phones, foldables, and tablets. It gets Material top app bars, overflow menus, and the keyboard shortcuts helper.
- `packages/mobile-core`: a Kotlin Multiplatform library with everything that is not UI. It holds the protocol types, the WebSocket to the host, the thread store, Linker Connect sign-in, and recent hosts. It replaces the Swift package `apps/ipad/Packages/LinkerEditKit`.

Both apps stay clients of a desktop host for chat, like the iPad app today. The agent still edits in desktop Resolve. The desktop app stays Electron with the Svelte UI, and the Mac keeps that desktop app.

The iPad also edits on its own. It pulls a project from Google Drive, you edit it in DaVinci Resolve for iPad, and **Done editing** puts it back on Drive. That flow is in "Editing on the iPad from Google Drive" below, and it is the first thing this plan ships.

Phone screenshots in reviews come from the real app on a simulator or an emulator. The web UI at phone width stops counting as a phone screenshot.

## Why native, and why a Kotlin core

Three options were weighed.

**GPUI.** GPUI has backends for macOS, Linux, and Windows only. The one mobile port is the community crate [`gpui-mobile` 0.1.0](https://docs.rs/crate/gpui-mobile/0.1.0), which calls itself early development. GPUI draws every widget itself, so it can never give the system menu bar, Liquid Glass, context menus, or Material controls. It fails the native-menus goal before anything else.

**Expo and React Native, as T3 Code does it.** T3 Code's `apps/mobile` is Expo 58 with React Native 0.88. It shares TypeScript packages (`@t3tools/contracts`, `@t3tools/client-runtime`) with its React web UI. To feel native it still needed these extra parts:

- 12 of its own Swift and Kotlin modules under `apps/mobile/modules`, for the terminal, the composer editor, the diff view, native controls, and more.
- A fork of `react-native-screens` to keep UIKit headers working on iOS 26.
- Its own layer that draws the columns in JS on Android and on iPadOS 18 to 25. Android never shows a native header there ([`docs/internals/11_mobile-layout.md`](https://github.com/pingdotgg/t3code/blob/main/docs/internals/11_mobile-layout.md)).

Our web UI is Svelte, so React Native would share no UI code with it. We would also throw away the working SwiftUI iPad app. React Native buys us nothing that T3 Code gets from it.

**Native UI per platform, logic in Kotlin.** SwiftUI and Compose give the real menus and controls with no forks. The logic goes in Kotlin Multiplatform for two reasons:

- The protocol grows with every feature, such as projects on computers, sync, and approvals. One Kotlin core means each protocol change is written once, not once in Swift and once in Kotlin.
- This machine runs Windows and has no Swift. Today the iPad logic only builds and tests on GitHub macOS runners. Kotlin core tests run on the JVM, so they run here and on the cheap Linux CI runner. Only the iOS framework build needs macOS.

Swift reaches the core through Objective-C export with [SKIE](https://skie.touchlab.co), which turns Kotlin `Flow` into Swift `AsyncSequence` and sealed classes into Swift enums. Kotlin's own Swift export is still Alpha in the [Kotlin docs](https://kotlinlang.org/docs/native-swift-export.html), so we do not use it yet. SKIE supports Kotlin up to a fixed version, so the Kotlin version is pinned to what SKIE supports.

## What we copy from T3 Code

- **One layout decision per layer.** A screen never asks which platform or width it runs on. The shell picks columns from a width class, using T3 Code's breakpoints: compact under 600 pt, medium from 600 to 720 pt, and expanded above that. On iOS 26 the columns are one `NavigationSplitView`. On Android they are `ListDetailPaneScaffold` and `NavigationSuiteScaffold`.
- **Select versus drill in.** Picking a thread replaces the detail column. Opening a tool card pushes a page so Back returns. These are two different calls, never one `navigate`.
- **Recorded fixtures as the contract.** The desktop already records real server messages (`apps/desktop/scripts/ipad-fixtures.test.ts`). The Kotlin core tests decode every one, and the test fails on a server message type with no Kotlin case.
- **Three variants installed side by side.** `Linker-Edit Dev`, `Linker-Edit Preview`, and `Linker-Edit` each have their own bundle id and app id.
- **A screenshot script.** T3 Code runs `scripts/mobile-showcase.ts` against demo data. Our iPad app already has `DemoData.swift` and `LinkerEditUITests/ScreenshotTests.swift`. The Android app gets the same demo store, and both run on every PR in CI.

## Editing on the iPad from Google Drive

Resolve for iPad has no scripting, so the agent cannot edit there ([`docs/ipad-plan.md`](ipad-plan.md)). The iPad edits by hand in Resolve for iPad, on a copy of the project that the app pulls from Google Drive. This builds on two things that already exist:

- The file hand-off of the iPad plan (bridge C). A project travels to Resolve for iPad as a `.drp` file, and `packages/drp` reads it.
- The Drive sync of [`docs/brands-and-drive-plan.md`](brands-and-drive-plan.md). Google sign-in (#60) and the sync engine (#62) are merged. A project on Drive is the folder `Linker-Edit/<brand>/<sub-brand>/<series>/<project>`. It holds the media, `linker-edit.json`, and `resolve/<name>.drp`.

### The flow

1. On the iPad, you sign in to Google in Linker-Edit. The **Google Drive** list shows every project folder, found with the scan rule of Drive plan PR F (a folder that holds `linker-edit.json`, looked for two levels down).
2. You tap **Edit on this iPad**. The app shows the download size next to the iPad's free space. It asks for the project's lock (below). When a desktop holds it, that desktop exports `resolve/<name>.drp`, uploads it, and passes the lock to the iPad.
3. The app downloads the project into its own `Documents/<project>/` folder. It skips `.linker-edit/` and `.git/`, as the desktop sync does. The folder shows in the Files app under **On My iPad > Linker-Edit**, so Resolve for iPad can open it. Downloads run as background transfers, so they go on while the app is closed.
4. You tap **Open in Resolve**. The app hands the `.drp` to Resolve through the share sheet. If Resolve does not take it there (check P0), the app shows the import steps for Resolve's Project Manager instead.
5. You edit in Resolve for iPad. When you finish, you export the project from Resolve into the same folder.
6. You tap **Done editing**. The app finds the `.drp` that is newer than the download and uploads it as `resolve/<name>.drp`. It also uploads new media, such as clips you recorded on the iPad. Then it frees the lock. The next desktop that opens the project imports that `.drp` (Drive plan PR E).

While the iPad holds the lock, desktop chat on that project still works, but the agent cannot change it. The sidebar on every computer shows **Editing on iPad**.

### The lock, shared by desktop and iPad

Drive plan PR E puts a lock in `resolve/lock.json`. The iPad uses the same file, so its shape lives here and E builds to it:

```ts
// resolve/lock.json in the project's Drive folder. No file means the project is free.
interface ResolveLock {
	version: 1;
	holder: { computerId: string; name: string; kind: "desktop" | "ipad" };
	/** When the holder took the lock. */
	since: string;
	/** The holder writes this at most once an hour while it runs. Older than a day means the lock is stale, and anyone may take over. */
	seenAt: string;
	/** Set by a device that wants the project. The holder sees it through the Drive changes feed, hands off, and writes the lock with the asker as holder. */
	wanted: { computerId: string; name: string; kind: "desktop" | "ipad"; at: string } | null;
	/** md5 of `resolve/<name>.drp` when the holder took it. Done editing refuses to upload over a different file. */
	drpMd5: string | null;
}
```

Drive has no compare-and-swap. A device that writes the lock reads it back after 5 seconds and gives up if another device won. One person with a few devices makes a race rare, and the read-back makes a lost race visible.

`drive.file` lets an app see only the files that the app made. Google counts every OAuth client in one Google Cloud project as the same app, so the iPad client must live in the same Cloud project as the desktop client. Check P0 proves it.

### What has to be true first (P0, on your iPad)

These checks need you and the iPad. They come from Phase 0 of the iPad plan, which has not run yet. Each result changes what I1 builds.

- [ ] Resolve for iPad is on the same major version as desktop Resolve 21.1.2, and imports a desktop `.drp` from **On My iPad**.
- [ ] Resolve for iPad finds the media when the clips sit next to the `.drp` in the same relative folders as on Drive. If it shows them offline, PR I2 below rewrites the media paths in the `.drp` before you open it.
- [ ] Resolve for iPad shows up in the share sheet for a `.drp`. If it does not, **Open in Resolve** shows the import steps.
- [ ] Resolve for iPad exports a `.drp` into a folder in Files, and the desktop imports it with every clip online.
- [ ] A file that the desktop app uploaded with `drive.file` is visible to an iOS OAuth client in the same Cloud project.

## PRs in landing order

| PR | Branch | Depends on | Touches |
| --- | --- | --- | --- |
| E | `feat/resolve-handoff` | main | Drive plan PR E, built to the lock shape above |
| F | `feat/drive-projects` | main | Drive plan PR F |
| M1 | `chore/mobile-core-skeleton` | main | `packages/mobile-core/**`, `gradlew*`, `settings.gradle.kts`, `.github/workflows/mobile-core.yml` |
| M2 | `feat/mobile-core` | M1 | `packages/mobile-core/**`, `apps/desktop/scripts/ipad-fixtures.test.ts` |
| D1 | `feat/core-drive` | M1 | `packages/mobile-core/src/**/drive/**` |
| D2 | `feat/core-drive-checkout` | D1 | `packages/mobile-core/src/**/drive/**` |
| M3 | `refactor/apple-on-core` | M2 | `apps/ipad/**`, `.github/workflows/ipad.yml` |
| I1 | `feat/ipad-drive` | M3, D2, E, F, P0 | `apps/ipad/LinkerEdit/**`, `apps/ipad/project.yml` |
| I2 | `feat/core-drp-relink` | D2, only if P0 says so | `packages/mobile-core/src/**/drp/**` |
| M4 | `chore/apps-apple` | M3 | `git mv apps/ipad apps/apple`, and every file that names the old path |
| M5 | `feat/iphone` | M4 | `apps/apple/LinkerEdit/**`, `apps/apple/project.yml` |
| M6 | `feat/apple-menus` | M4 | `apps/apple/LinkerEdit/**` |
| M7 | `feat/android-shell` | M2 | `apps/android/**`, `.github/workflows/android.yml` |
| M8 | `feat/android-chat` | M7 | `apps/android/**` |
| M9 | `feat/android-menus` | M8 | `apps/android/**` |
| M10 | `ci/mobile-release` | M5, M8 | `.github/workflows/mobile-release.yml`, `RELEASING.md` |

The dependency graph:

```text
main ─┬─ E ──────────────────────────┐
      ├─ F ──────────────────────────┤
      └─ M1 ─┬─ M2 ─┬─ M3 ───────────┼─ I1 ── M4 ─┬─ M5 ──┐
             │      │                │            └─ M6   ├── M10
             │      └─ M7 ── M8 ─┬───┼────────────────────┘
             │                   └─ M9
             └─ D1 ── D2 ────────────┘
                       └─ I2 (only if P0 needs it)
```

E, F, and M1 start at once from main. They touch different folders. After M1, the core line (M2) and the Drive line (D1, D2) run side by side, because they touch different packages under `packages/mobile-core/src/`. I1 is the first app PR that ships, and it waits for P0. M4 renames the folder after I1, so I1 does not rebase over a rename. The Android line (M7 to M9) is independent after M2. M5 and M6 both edit `apps/apple/LinkerEdit/**`. They land one after the other, and the second rebases.

Review-gated PRs change an interaction, so they wait for your review before merge: E, F, I1, M5, M6, M8, and M9.

## Before M1: setup on this machine and in accounts

These steps need you. M1 to M9 can still be built and verified in CI without them, but live checks on your devices cannot.

- [ ] Install JDK 21 and the Android SDK with Android Studio (`winget install Google.AndroidStudio`). Today `java` is missing and there is no `%LOCALAPPDATA%\Android\Sdk`.
- [ ] Turn on **Device hub** and **Agent device access** in T3 Code under **Settings > Integrations > Devices**. Then agents can open the Android emulator and take real phone screenshots. It takes effect in a new thread.
- [ ] Apple Developer Program account, for TestFlight on your iPhone and iPad. M10 needs it. Thread 7 of the iPad plan already waits on the same account.
- [ ] Google Play Console account, for internal testing on Android. M10 needs it.
- [ ] Google Cloud OAuth clients in one Cloud project: the **Desktop app** client that Drive plan PR C waits on, and an **iOS** client with bundle id `cool.linker.LinkerEdit`. D1's live check and I1 need both.

There is no Mac here. iOS simulator runs, and so iOS screenshots, come from the macOS CI job. Live checks on your iPad need the app on it. With the Apple Developer account, CI uploads it to TestFlight. Without it, AltServer for Windows can install the CI-built app with a free Apple ID, and it must be installed again every 7 days.

## M1: Kotlin core skeleton

- [ ] Depends on: main.
- [ ] Files: `packages/mobile-core/build.gradle.kts`, `packages/mobile-core/src/commonMain/**`, `packages/mobile-core/src/commonTest/**`, root `settings.gradle.kts`, `gradle/libs.versions.toml`, `gradlew`, `gradlew.bat`, `.github/workflows/mobile-core.yml`.
- [ ] Change: a Kotlin Multiplatform module with `jvm`, `iosArm64`, and `iosSimulatorArm64` targets. The `androidTarget` comes with M7, because it needs the Android SDK, and this machine has none yet. It has one type, `RetryPolicy`, ported from `HostConnection.swift` with its test. The Kotlin version is pinned to the newest one SKIE supports.
- [ ] Result: `./gradlew :mobile-core:jvmTest` passes on Windows and on `ubuntu-latest`. The macOS job builds `LinkerEditCore.xcframework`.
- [ ] Unit: `RetryPolicy` gives 1, 2, 4, 8, 10, 10 seconds for attempts 1 to 6, the same as the Swift test.
- [ ] Live: not applicable, no app uses it yet.
- [ ] Perf: the Linux CI job finishes in under 5 minutes with a warm Gradle cache. Record the time.

## M2: protocol, connection, and store in Kotlin

- [ ] Depends on: M1.
- [ ] Files: `packages/mobile-core/src/**`, the fixture recorder `apps/desktop/scripts/ipad-fixtures.test.ts`.
- [ ] Change: port `LinkerEditKit` to Kotlin, file by file.
  - `Protocol.swift`, `Decoding.swift`, and `JSONValue.swift` become `kotlinx.serialization` sealed classes, with `JsonElement` for free-form values.
  - `HostConnection.swift` uses Ktor WebSockets, with the OkHttp engine on Android and the Darwin engine on iOS.
  - `Store.swift` exposes `StateFlow`.
  - `LinkerConnect.swift` and `PKCE.swift` move whole. The browser step stays in each app (`ASWebAuthenticationSession` on iOS and Custom Tabs on Android).
  - `SecretStore.swift` becomes an `expect` class with Keychain and Android Keystore `actual`s.
  - `RecentHosts.swift` and `ToolLabels.swift` move whole.
  - The fixtures move to `packages/mobile-core/src/commonTest/resources/fixtures/`, and the recorder writes there.
- [ ] Result: the Kotlin core decodes every recorded server message and encodes every client message byte-equal to its fixture.
- [ ] Unit: each Swift test in `LinkerEditKit/Tests` has a Kotlin twin. The fixture test fails on a server message type with no Kotlin case. Prove the failure once by adding a fake type to a fixture.
- [ ] Live: a JVM test connects to a real desktop host started by the e2e config (`"resolveMcp": ""`, `resolveHere: false`). It sends `send`, receives the reply items, and gets `refused(401)` with a wrong token.
- [ ] Perf: decoding a 1,000-item snapshot, built in the test from the recorded items, takes under 50 ms on the JVM. Measure the Swift kit on the macOS runner first as the baseline.

## E and F: the desktop side of Drive

E and F are PRs E and F of [`docs/brands-and-drive-plan.md`](brands-and-drive-plan.md), with their checks as written there. This plan adds one rule. E writes and reads `resolve/lock.json` in the `ResolveLock` shape above, including `wanted`, so a desktop hands off to an iPad the same way it hands off to another desktop.

- [ ] E unit: the lock moves between free, held, wanted, and stale, with an iPad as the asker in at least one case.
- [ ] E live: with the desktop holding a project, write a `wanted` entry for a fake iPad into `lock.json` on Drive. Pass when the desktop uploads a fresh `.drp` and the lock names the fake iPad as holder.

## D1: Google Drive in the Kotlin core

- [ ] Depends on: M1.
- [ ] Files: `packages/mobile-core/src/commonMain/kotlin/**/drive/**` and its tests.
- [ ] Change: Google sign-in with PKCE for installed apps, token refresh, and a Drive client. The client lists folders, reads `linker-edit.json`, and runs the project scan of PR F. It plans downloads as a list of `{ driveId, path, size, md5 }` and does resumable uploads in 8 MiB chunks. Each app runs the transfers itself, because large downloads must outlive the app (a background `URLSession` on iOS). The browser step of sign-in stays in each app.
- [ ] Result: the core lists the Linker-Edit projects on a Drive account.
- [ ] Unit: the scan and the upload resume run against a fake Drive on Ktor's `MockEngine`, with the same cases as `apps/desktop/e2e/fake-google.ts`.
- [ ] Live: a JVM test with your iOS client id signs in through the browser, lists the projects that the desktop made, and finds the one moved there by F.
- [ ] Perf: listing a tree of 1,000 folders takes under 5 seconds, the bar of PR F.

## D2: lock, check-out, and check-in in the Kotlin core

- [ ] Depends on: D1.
- [ ] Files: `packages/mobile-core/src/commonMain/kotlin/**/drive/**` and its tests.
- [ ] Change: the `ResolveLock` state machine, and two pure planners. Check-out turns a Drive listing and the lock into lock writes and downloads. Check-in turns the local folder, the download record, and the lock into uploads and the lock release. The planners return steps. They do no I/O.
- [ ] Result: the app has one call for **Edit on this iPad** and one call for **Done editing**.
- [ ] Unit: a table of cases. They cover a free project, a project held by an online desktop, a stale lock, a lost race on read-back, a `.drp` changed on Drive while the iPad held the lock, no new `.drp` at **Done editing**, and new media on the iPad.
- [ ] Live: covered by I1.
- [ ] Perf: none.

## I1: Google Drive projects on the iPad

- [ ] Depends on: M3, D2, E, F, and the P0 checks.
- [ ] Files: `apps/ipad/LinkerEdit/**`, `apps/ipad/project.yml` (`UIFileSharingEnabled`, `LSSupportsOpeningDocumentsInPlace`, and the Google redirect URL scheme).
- [ ] Change: the flow above. It adds Google sign-in, the **Google Drive** list, **Edit on this iPad** with download progress, **Open in Resolve**, and **Done editing**. Projects on the iPad show their state: downloading, ready to edit, editing, or uploading.
- [ ] Result: you edit a desktop project in Resolve for iPad, with no cable and no desktop session, and the desktop picks up your edit.
- [ ] Unit: UI tests on the simulator with a fake Drive. They cover the list, a download, **Done editing**, and the error when the iPad is short of space.
- [ ] Live: on desktop, move a project to Drive with F. On the iPad, run **Edit on this iPad** and see the desktop hand off. Trim one clip in Resolve for iPad, export, and tap **Done editing**. Open the project on desktop. Pass when the trim is there and every clip is online.
- [ ] Perf: a 5 GB project downloads at 70 percent or more of the speed of the same files through the Google Drive app on the same iPad and network. Measure the Google Drive app first.

## I2: rewrite media paths in the `.drp` (only if P0 needs it)

- [ ] Depends on: D2, and a P0 result that Resolve for iPad shows the media offline.
- [ ] Files: `packages/mobile-core/src/commonMain/kotlin/**/drp/**`.
- [ ] Change: port the media path patch of `packages/drp` to Kotlin. Check-out rewrites each clip path in the `.drp` to the iPad folder before **Open in Resolve**. Check-in leaves the exported `.drp` alone, because desktop PR E relinks with `MediaPool.RelinkClips`.
- [ ] Unit: the Kotlin patch and `packages/drp` give the same XML for the sample `.drp` files.
- [ ] Live: the I1 scenario, with every clip online on the iPad.
- [ ] Perf: none.

## M3: the Apple app on the Kotlin core

- [ ] Depends on: M2.
- [ ] Files: `apps/ipad/project.yml`, `apps/ipad/LinkerEdit/**`, `.github/workflows/ipad.yml`. It deletes `apps/ipad/Packages/LinkerEditKit`.
- [ ] Change: the app links `LinkerEditCore.xcframework` built by Gradle with SKIE, through a local Swift package. `AppModel.swift` reads the core store's `Flow`s as `AsyncSequence`s. The views do not change.
- [ ] Result: the iPad app looks and behaves as it did before. It has less Swift.
- [ ] Unit: the CI job builds the framework, then the app, then runs the UI tests.
- [ ] Live: `ScreenshotTests` on the iPad simulator match the screenshots from main pixel for pixel, apart from the clock. On your iPad, connect to the desktop, send a message, approve a tool, and see the reply.
- [ ] Perf: cold start to first frame on the iPad simulator, measured with `XCTApplicationLaunchMetric` on main first. It fails if it is more than 150 ms slower. App size grows by less than 15 MB.

## M4: rename `apps/ipad` to `apps/apple`

- [ ] Depends on: M3.
- [ ] Files: `git mv apps/ipad apps/apple`, `.github/workflows/ipad.yml`, `AGENTS.md`, `README.md`, `apps/desktop/shared/protocol.ts`, `apps/desktop/scripts/ipad-fixtures.test.ts`, and the path links in `docs/ipad-plan.md` and `docs/sync-plan.md`.
- [ ] Change: the rename only. `rg -n "apps/ipad"` returns nothing afterwards, apart from history in plan docs.
- [ ] Result: same app, new path.
- [ ] Unit and live: the CI job from M3 passes unchanged.
- [ ] Perf: not applicable.

## M5: iPhone

- [ ] Depends on: M4.
- [ ] Files: `apps/apple/project.yml` (`TARGETED_DEVICE_FAMILY: "1,2"`), `apps/apple/LinkerEdit/Views/**`, `apps/apple/LinkerEditUITests/ScreenshotTests.swift`.
- [ ] Change: one `NavigationSplitView` drives all three width classes. At compact width the sidebar is the root and threads push. The preview panel becomes a sheet when its column does not fit. The composer sits above the keyboard with the glass controls of the iPad app.
- [ ] Result: on an iPhone you pick a computer, pick a thread, chat, approve tools, and open a preview.
- [ ] Unit: a test per width class that feeds the shell a width and checks which columns it shows.
- [ ] Live: `ScreenshotTests` run on an iPhone 17 simulator and an iPad simulator, in light and dark mode. On your iPhone, run the same scenario as in M3.
- [ ] Perf: scrolling a 1,000-item thread on the iPhone simulator keeps under 1% hitched frames with `XCTOSSignpostMetric.scrollingAndDecelerationMetric`.

## M6: Apple menu bar, shortcuts, and context menus

- [ ] Depends on: M4.
- [ ] Files: `apps/apple/LinkerEdit/LinkerEditApp.swift`, `apps/apple/LinkerEdit/Views/**`.
- [ ] Change: SwiftUI `.commands` fill the iPadOS 26 menu bar.
  - **File** has New thread (Cmd+N) and Switch computer.
  - **View** has Show sidebar and Show preview.
  - **Thread** has Stop (Cmd+.), Approve (Cmd+Return), and Deny.
  - Threads and computers in the sidebar get `.contextMenu` with the same actions. Holding Cmd shows the shortcut list.
- [ ] Result: with a keyboard on the iPad, you run a whole turn without touching the screen. The same actions are a long press away on iPhone.
- [ ] Unit: a test that every `Command` case appears in the menu and has an action.
- [ ] Live: a UI test opens each menu and runs New thread and Stop. On your iPad with a keyboard, start a turn with Cmd+N and stop it with Cmd+.
- [ ] Perf: not applicable.

## M7: Android shell and connect

- [ ] Depends on: M2.
- [ ] Files: `apps/android/**` (Gradle module `:android` in the root build), `.github/workflows/android.yml`.
- [ ] Change: a Compose app with Material 3, dynamic color, and edge to edge. It has the width-class shell (`NavigationSuiteScaffold` plus `ListDetailPaneScaffold`), a computer list from `RecentHosts`, sign-in through Custom Tabs, and connection state. It has a demo store matching `DemoData.swift`.
- [ ] Result: the app installs, you sign in with Linker, and you see your computers and their threads.
- [ ] Unit: Compose UI tests on the JVM with Robolectric for the computer list, the sign-in screen, and each width class.
- [ ] Live: on the Android emulator through Device hub, sign in and see the desktop host listed and connected. Take screenshots at phone and tablet size, light and dark.
- [ ] Perf: cold start to first frame on a Pixel 9 emulator under 800 ms, from Macrobenchmark `StartupTimingMetric`, with a baseline profile.

## M8: Android chat and approvals

- [ ] Depends on: M7.
- [ ] Files: `apps/android/**`.
- [ ] Change: the thread view with tool cards, the composer, Allow and Deny, Stop, and the preview panel. They mirror `ChatView.swift`, `ComposerView.swift`, and `PreviewPanel.swift`. Predictive back pops a drilled page.
- [ ] Result: on an Android phone you run a whole turn as on the iPad.
- [ ] Unit: Robolectric tests feed each server fixture into the thread view and check what it shows.
- [ ] Live: on the emulator, send a message to the desktop host, approve a tool, see the reply, and stop a second turn. On a real Android phone, if you have one, run the same scenario.
- [ ] Perf: scrolling a 1,000-item thread keeps under 1% janky frames, from Macrobenchmark `FrameTimingMetric`.

## M9: Android menus and keyboard

- [ ] Depends on: M8.
- [ ] Files: `apps/android/**`.
- [ ] Change: the top app bar holds the same actions as the Apple menu bar, with the rest in its overflow `DropdownMenu`. A long press on a thread opens the same actions. With a hardware keyboard, Ctrl+N, Ctrl+Enter, and Escape work, and `onProvideKeyboardShortcuts` fills the system shortcuts list (Meta+/).
- [ ] Result: the Android app has the same actions in the same places as the Apple app, in Android's own controls.
- [ ] Unit: a test that every `Command` case from the core has a menu item and a shortcut.
- [ ] Live: on a tablet emulator with a keyboard, start a turn with Ctrl+N and stop it with Escape. Open the system shortcut list and see the app's shortcuts.
- [ ] Perf: not applicable.

The list of actions and their shortcuts lives once, as `Command` in `packages/mobile-core`. M6 and M9 both read it.

## M10: signed builds for TestFlight and Play

- [ ] Depends on: M5, M8, and both accounts from the setup list.
- [ ] Files: `.github/workflows/mobile-release.yml`, `RELEASING.md`.
- [ ] Change: the Release workflow also uploads the Apple app to TestFlight and the Android app to Play internal testing, with the same `v2026.M.D` names as desktop releases. The Dev, Preview, and production variants each have their own ids.
- [ ] Result: a release puts a new build on your iPhone, your iPad, and your Android device without a cable.
- [ ] Unit: the workflow runs on a test tag in dry-run mode and produces both signed files.
- [ ] Live: install the Preview build from TestFlight and from Play, and run the M3 scenario on each.
- [ ] Perf: not applicable.

## Open questions

- **The agent on a project that the iPad holds.** In this plan it waits until **Done editing**. A later step could let the desktop agent patch the iPad's `.drp` with `packages/drp`, but two editors on one `.drp` need a merge, and Resolve's own edit always wins today.
- **Editing from Drive on Android.** Resolve has no Android app, so Android lists Drive projects but does not check them out.

## What stays unproven

- SKIE with the pinned Kotlin version on Xcode 26. M1 proves the framework builds. M3 proves the app runs on it.
- Ktor's Darwin WebSocket against the host over Tailscale and over the Connect tunnel. Only the M3 live check on your iPad shows that.
- Every iOS live check until the app is on your iPad through TestFlight or AltServer, because there is no Mac here.
- Every P0 check. Until they pass, I1 is built against the iPad plan's guesses about Resolve for iPad.
- That Google treats the desktop and iOS clients of one Cloud project as one app under `drive.file`.
