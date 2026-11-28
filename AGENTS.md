# Framework Change Workflow

For every change under `packages/`, `scripts/`, framework protocols, or renderer behavior:

1. Read `.github/workflows/tests.yml`, `scripts/testing/suites.mjs`, and `docs/contributing/testing.md` to identify the CI jobs and suite commands affected by the change.
2. Add regression coverage in the owning package or renderer test target. A successful build alone does not establish runtime behavior. Register new browser suites in `scripts/testing/suites.mjs` so CI runs them.
3. Run the shared CI unit suite with `npm test`.
4. Run each affected runtime suite through `npm run test:ci -- <suite>`. For shared component or renderer behavior, run every platform suite that implements the behavior when the local environment supports it (`web`, `ios`, `macos`, `android-build`, `android`, and `harmony` as applicable).
5. Do not replace a required runtime suite with a build-only check. If hardware, an OS runner, or a required toolchain is unavailable, run the available checks and report the exact suite and missing prerequisite.
6. Finish with `git diff --check`, review the test results under `.verification/tests/<suite>/results.json`, and report passed, failed, skipped, and unavailable coverage separately.

The GitHub workflow is the source of truth for CI setup, runner prerequisites, and suite composition. Keep this workflow aligned with `.github/workflows/tests.yml` and `docs/contributing/testing.md` when either changes.
