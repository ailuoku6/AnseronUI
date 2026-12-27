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

All shared unit, formal, consumer, WebKit, Native, Wasm, layout, and Android jobs remain enabled. The current worktree has unrelated edits whose npm package test reports a TSLean version mismatch. The clean branch commit lets GitHub run that existing unit job against its checked out sources.
