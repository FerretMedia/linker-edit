# Native phone and tablet apps: plan

Status: plan, 2026-11-29. Nothing below is built yet.

## What changes

Linker-Edit gets two native mobile apps that share one Kotlin core:

- `apps/apple`: today's SwiftUI iPad app (`apps/ipad`), made universal so it runs on iPhone too. It gets the iPadOS 26 menu bar, keyboard shortcuts, and context menus.
- `apps/android`: a new Jetpack Compose app for Android phones, foldables, and tablets. It gets Material top app bars, overflow menus, and the keyboard shortcuts helper.
- `packages/mobile-core`: a Kotlin Multiplatform library with everything that is not UI. It holds the protocol types, the WebSocket to the host, the thread store, Linker Connect sign-in, and recent hosts. It replaces the Swift package `apps/ipad/Packages/LinkerEditKit`.

Both apps stay clients of a desktop host, like the iPad app today. The agent still edits in desktop Resolve. The desktop app stays Electron with the Svelte UI, and the Mac keeps that desktop app.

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

## PRs in landing order

| PR | Branch | Depends on | Touches |
| --- | --- | --- | --- |
| M1 | `chore/mobile-core-skeleton` | main | `packages/mobile-core/**`, `gradlew*`, `settings.gradle.kts`, `.github/workflows/mobile-core.yml` |
| M2 | `feat/mobile-core` | M1 | `packages/mobile-core/**`, `apps/desktop/scripts/ipad-fixtures.test.ts` |
| M3 | `refactor/apple-on-core` | M2 | `apps/ipad/**`, `.github/workflows/ipad.yml` |
| M4 | `chore/apps-apple` | M3 | `git mv apps/ipad apps/apple`, and every file that names the old path |
| M5 | `feat/iphone` | M4 | `apps/apple/LinkerEdit/**`, `apps/apple/project.yml` |
| M6 | `feat/apple-menus` | M4 | `apps/apple/LinkerEdit/**` |
| M7 | `feat/android-shell` | M2 | `apps/android/**`, `.github/workflows/android.yml` |
| M8 | `feat/android-chat` | M7 | `apps/android/**` |
| M9 | `feat/android-menus` | M8 | `apps/android/**` |
| M10 | `ci/mobile-release` | M5, M8 | `.github/workflows/mobile-release.yml`, `RELEASING.md` |

The dependency graph:

```text
main ── M1 ── M2 ─┬─ M3 ── M4 ─┬─ M5 ──┐
                  │            └─ M6   ├── M10
                  └─ M7 ── M8 ─┬───────┘
                               └─ M9
```

The Apple line (M3 to M6) and the Android line (M7 to M9) are independent after M2. They touch different folders, so two owners can run them at the same time. M5 and M6 both edit `apps/apple/LinkerEdit/**`. They land one after the other, and the second rebases.

Review-gated PRs change an interaction, so they wait for your review before merge: M5, M6, M8, and M9.

## Before M1: setup on this machine and in accounts

These steps need you. M1 to M9 can still be built and verified in CI without them, but live checks on your devices cannot.

- [ ] Install JDK 21 and the Android SDK with Android Studio (`winget install Google.AndroidStudio`). Today `java` is missing and there is no `%LOCALAPPDATA%\Android\Sdk`.
- [ ] Turn on **Device hub** and **Agent device access** in T3 Code under **Settings > Integrations > Devices**. Then agents can open the Android emulator and take real phone screenshots. It takes effect in a new thread.
- [ ] Apple Developer Program account, for TestFlight on your iPhone and iPad. M10 needs it. Thread 7 of the iPad plan already waits on the same account.
- [ ] Google Play Console account, for internal testing on Android. M10 needs it.

There is no Mac here. iOS simulator runs, and so iOS screenshots, come from the macOS CI job. Live checks on iOS run on your iPad and iPhone through TestFlight after M10. Before M10 they run from a CI-signed development build, if you install one by cable.

## M1: Kotlin core skeleton

- [ ] Depends on: main.
- [ ] Files: `packages/mobile-core/build.gradle.kts`, `packages/mobile-core/src/commonMain/**`, `packages/mobile-core/src/commonTest/**`, root `settings.gradle.kts`, `gradle/libs.versions.toml`, `gradlew`, `gradlew.bat`, `.github/workflows/mobile-core.yml`.
- [ ] Change: a Kotlin Multiplatform module with `jvm`, `androidTarget`, `iosArm64`, and `iosSimulatorArm64` targets. It has one type, `RetryPolicy`, ported from `HostConnection.swift` with its test. The Kotlin version is pinned to the newest one SKIE supports.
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

- **Is the Kotlin core worth rewriting 1,515 lines of working Swift?** This plan says yes, for the two reasons in "Why native, and why a Kotlin core". The other choice keeps `LinkerEditKit` and writes a second Kotlin client for Android, held together by the same fixtures. It skips M3 and the SKIE dependency, but every later protocol change is then written twice. M2 can start either way.
- **iPad handoff to Resolve for iPad.** The .drp handoff in [`docs/ipad-plan.md`](ipad-plan.md) stays iPad-only, because no Resolve exists on phones or Android.

## What stays unproven

- SKIE with the pinned Kotlin version on Xcode 26. M1 proves the framework builds. M3 proves the app runs on it.
- Ktor's Darwin WebSocket against the host over Tailscale and over the Connect tunnel. Only the M3 live check on your iPad shows that.
- Every iOS live check until you have TestFlight or a cable-installed build, because there is no Mac here.
