# Linux Apple renderer experiment

Branch pushes trigger the Tests workflow, with release tags still delegated to Publish. Pushes to `experiment/linux-apple-ci` run `ios-linux` and `macos-linux` in place of the iOS Simulator and macOS runtime suites. Pull requests, manually triggered Tests, and release tests retain the native suites. The manually triggered Platform benchmarks workflow keeps its existing Apple runner jobs.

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

## iDroid native rendering

The separate [iDroid renderer experiment](../../.github/workflows/idroid.yml) runs on two GitHub-hosted `ubuntu-24.04-arm` runners. Only changes to the iDroid workflow or its probe directory on `experiment/linux-apple-ci` automatically start the authorized firmware experiment. Manual dispatch requires confirming the Apple OS terms and is available once the workflow exists on the default branch. No pull request or publish job invokes it.

The pinned [boot-and-test Action](https://github.com/ShintoKosei/xcode-linux-arm-action/tree/722e10eae4c7c2e28ad460541923e37dbd68cb49/actions/boot-and-test) builds iDroid, downloads firmware from Apple and stages a small ARM64 application. Its mobile helper launches the iOS app. The macOS job adds a launch entry to the disposable guest image before boot because this version only copies a macOS app into Applications. No runner login, Xcode archive, signing key or Apple ID is supplied.

[Probe.swift](../../.github/scripts/idroid/Probe.swift) sends two JSON commits directly to the production Swift renderer. The first positions two colored views and an empty text node. The next changes the text and background. The final screen must contain a red left block, blue right block and white text pixels on green. The checker allows color differences across profiles and measures display scale. It checks the presence of glyphs without recognizing the string. A guest boot or desktop screenshot alone cannot pass. Each job independently checks the application view bitmap (UIKit layer rendering or AppKit display caching) and the final panel screenshot. Both must pass. Inspect `view.png`, `boot.png`, `renderer.png`, the measurement JSON and available guest diagnostics in the `idroid-ios` and `idroid-macos` artifacts. Early setup errors may only appear in the job log.

The test covers this scene only. The app is prebuilt on a Mac and does not contain the AOT Core, exercise XCUITest, or measure performance. Production iOS and macOS suites remain separate. To rebuild fixtures on Apple Silicon with Xcode, use a clean checkout and run:

```sh
bash .github/scripts/idroid/fixtures.sh prepare
```

Publish only `ios.tgz`, `macos.tgz` and `sources.sha256` from `.verification/idroid/fixtures/` to a separate fixture ref (currently `experiment/idroid-render-probes`). Check the archives before publishing and update the pinned fixture commit in the workflow. Each guest verifies the checkout against the source digest before extracting the corresponding app. A change to the renderer requires new fixtures before it can be evaluated in iDroid. Never commit firmware, SDKs, credentials or private signing material.
