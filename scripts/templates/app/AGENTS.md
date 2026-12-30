# AnseronUI App Instructions

Read the relevant project skill before editing shared UI or debugging a running page:

- Shared TSX, hooks, TypeScript and cross-platform APIs: [AnseronUI development](.agents/skills/anseronui-development/SKILL.md)
- Running pages, DevTools and `anseronui inspect`: [AnseronUI debugging](.agents/skills/anseronui-debugging/SKILL.md)

Use the generated app's `anseronui.config.json` and scripts as the source of truth for pages, build targets and run commands. Shared UI uses AnseronUI's component runtime. Native targets use AOT; Web compiles to JavaScript. Verify changes with the target build and runtime. Web success does not prove native AOT compatibility.

## Business rules and Lean

1. For every business change, translate the user's requirement into a rule in [business.contracts.json](business.contracts.json). Use a stable ID, the requirement in plain language, input assumptions and testable guarantees. Include boundary cases and failure paths. Derive guarantees from the requirement independently of the implementation. Record unresolved decisions.
2. Extract calculations and decisions from components, callbacks, methods and arrows into named top-level functions with explicit parameter types. Run `npm run --silent contracts:draft` for signatures. Merge the new entries under `contracts.draft.rules`. Fill the empty fields before writing. Use `result` in each `ensures` expression.
3. Run `npm run contracts:write` to insert missing JSDoc. Review the diff. Keep existing documentation. If a function already has documentation, add the tags manually. Review every assumption against callers. Add a positive example and a failing mutation for each rule.
4. Run `npm run check`, `npm run --silent prove:ci` and `npm run verify`. Inspect `contracts.targets`, `coverage.business.contracts`, `proofs[].ts2lean.witness` and exit codes. Reproduce counterexamples, repair the implementation and rerun. Keep the failing input as a test. Report missing Lean or unsupported cases explicitly.
5. Never delete a requirement, narrow inputs, relax guarantees, reduce coverage or rewrite a baseline to clear a failure. Surface intended spec changes for separate review. Use `npm run prove -- --memory --strict --file path` for resource changes. For a reviewed BigInt or Boolean function, set `certify: true` in `business.contracts.json` and run `npm run prove:ci` to require a kernel-checked translation certificate. `npm run prove:certify -- --file path` checks a selected file without the business coverage gate.
