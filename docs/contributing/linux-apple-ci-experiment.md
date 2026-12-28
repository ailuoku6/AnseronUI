# Apple renderer CI on Linux

[Tests](../../.github/workflows/tests.yml) runs on branch pushes, pull requests, non-release tags and manual dispatch. Publish calls the same workflow for releases. The required gate includes two Swift and Cairo suites and two native guest jobs. Failure, cancellation or absence of either guest blocks the gate. [Platform benchmarks](../../.github/workflows/platform-benchmarks.yml) calls the same guest workflows with longer artifact retention.

## Protocol and Canvas checks

On Ubuntu 24.04, install Node.js 24, Swift 6, a C compiler, and `libcairo2-dev`, then run:

```sh
npm run test:ci -- ios-linux
npm run test:ci -- macos-linux
```

Both jobs compile and execute production Swift code from their respective renderer directories. They verify UTF-8 commit chunks, duplicate and conflicting chunks, property updates, dark appearance, topology changes, and rollback of invalid batches.

The Canvas probe compiles the same Apple Canvas drawing header used by both renderers. A test-only Core Graphics adapter maps that API to Cairo. The test executes path, stroke, clear, and fill commands, then checks image pixels.

Reports are written under `.verification/tests/<suite>/`. GitHub uploads the result JSON, logs, and PNG image. To keep the runner workspace small, the workflow excludes the Swift module cache and test executables from artifacts.

These jobs do not execute UIKit, AppKit, Apple Core Graphics, the Xcode Simulator, XCUITest, window events, native font rendering, Apple GPU effects, or native performance tests. The Cairo image proves the shared Canvas command code against a Cairo adapter. It does not establish pixel equivalence with Apple's rendering stack.

All shared unit, formal, consumer, WebKit, Native, Wasm, layout, and Android jobs remain enabled.

## Apple guest rendering on Ubuntu

[Apple build](../../.github/workflows/apple-build.yml) runs once per target on Ubuntu x64. It uses a pinned [apple-cross-action](https://github.com/ShintoKosei/apple-cross-action/tree/28b9257b7a1e3605aae98864d1dd5141203909a5) to download Command Line Tools from Apple and install matching Swift tools. The iOS probe targets iOS 17 with the action's synthesized SDK from iOSSupport. This setting only affects the Linux test app. The build compiles the checked-out Swift renderer and test host, ad-hoc signs the app with rcodesign, and transfers only a tar archive of Probe.app within the run. No Xcode build runner or prebuilt fixture branch is required.

The repository owner confirmed authorization for Apple SDK and system software use on these runners. The workflows enable the corresponding license inputs. Anyone reusing these workflows must verify their own authorization before enabling them. Do not upload SDKs, Apple system images, provisioning profiles or signing keys.

| Workflow | Runner | Guest and probe |
| --- | --- | --- |
| [iDroid](../../.github/workflows/idroid.yml) | `ubuntu-24.04-arm` | The [boot-and-test Action](https://github.com/ShintoKosei/xcode-linux-arm-action/tree/722e10eae4c7c2e28ad460541923e37dbd68cb49/actions/boot-and-test) launches the ARM64 UIKit app. |
| [Embercore](../../.github/workflows/embercore.yml) | `ubuntu-24.04` | [Embercore](https://github.com/sn1wfy/embercore/tree/8ce559e433d8dc41b5e41d16a4114aa0a0439ad6) starts Intel macOS 26.7.3 user space with CPU compositing. A guest Aqua LaunchAgent runs the x86_64 AppKit app. |

Embercore builds its kernel, desktop session and installer tools first. After the host and Mach-O smoke tests, the disposable runner checks for space to hold the Apple installer and extracted desktop. The guest image stays on that runner. The capture script polls the panel for up to four minutes and stops the guest on exit. This experiment does not test Vulkan, Metal or GPU performance.

[Probe.swift](../../.github/scripts/idroid/Probe.swift) sends JSON commits directly to the production Swift renderer. The first positions two colored views and an empty text node. Subsequent patches turn the background green and alternate the text. The final screen must contain a red left block, blue right block and white text pixels on green. The checker allows color differences across profiles and measures display scale. It checks the presence of glyphs without recognizing the string. A guest boot or desktop screenshot alone cannot pass. Each job independently checks the application view bitmap (UIKit layer rendering or AppKit display caching) and the final panel screenshot. Both must pass. Inspect `view.png`, `boot.png`, `renderer.png`, the measurement JSON and available guest diagnostics in the `idroid-ios` and `embercore-macos` artifacts. Early setup errors may only appear in the job log.

Both jobs record the time to decode each prepared JSON patch, apply it and request synchronous layout. After eight warm-up updates, the checker requires 64 finite positive samples. It saves the raw milliseconds and nearest-rank p50 and p95 in `benchmark.json`. The manual benchmark artifacts are named `benchmark-ios` and `benchmark-macos`. The samples exclude image capture and display presentation.

This scene covers production renderer updates, layout and native text pixels. AOT host integration, XCUITest, drag, DevTools and full text measurement regressions remain in the local Xcode suites. Run `npm run test:ci -- ios`, `npm run test:ci -- macos` and, for the original virtual-list sampling, `npm run test:ci -- ios --benchmark-virtual-list` on a supported Mac. Guest microbenchmarks cannot be compared with virtual-list FPS or RSS.
