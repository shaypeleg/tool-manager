# Developer runtime implementation plan

## Playbook steps

1. `how` over the affected subsystem.
2. `architect` for parallel design exploration. Skipping stays as `architect skipped: <reason>`. Do not fold the design decision silently into implementation.
3. Write the throughput checkpoint as four todo items. A dimension that genuinely does not apply (single file, no fan-out) keeps its item with `n/a: <reason>` rather than being dropped:
   - **Blocking first steps.** Gates run before fan-out.
   - **Independent workstreams.** Disjoint files, services, or layers parallelize. Shared writes serialize.
   - **Shared mutable state.** Default to splitting the target (the **separate-before-serializing-shared-state** principle skill). Serialize only for real invariants.
   - **Smallest safe decomposition.** If one worker is best, name why.
4. Delegate code-writing to a subagent using your configured feature model (default `inherit-parent`) with a specific scope (file paths, named data shape and its organizing structure per **principle-model-the-domain**, a state machine over scattered booleans, a table/registry over branching, a typed model over repeated shape assumptions, chosen before the delegate writes logic, and success criteria). Review its diff yourself. When the implementation admits multiple valid shapes (error handling, abstraction layer, test structure), delegate via the **arena** skill instead so the runners surface the alternatives and the cross-judge guards the pick. Preserve implementation and review separation when native delegation is available. Respect the host's concurrency and nesting limits. When a child cannot delegate, it implements its assigned scope and the parent reviews the diff. When no independent worker is available, perform a separate review pass and report the reduced independence. Keep advancing the authorized work rather than waiting for a worker the host cannot create. Comments per **Comments**. Surgical edits, re-ground against the source for upstream-derived files. Port shared-primitive improvements to all consumers and verify each. Commit liberally.
5. Verify on the matching surface. "Inconclusive" or wrong-surface is not a pass. Flag it.
6. Rebase into small, ordered commits. Stack follow-ups.
   Use the **sequence-verifiable-units** principle skill, building, verifying, and committing each small unit before the next.
7. If the design is contested, `interrogate` before shipping.
8. Run **Opening a PR**.


## Run phases

- [x] Inspect existing runtime and preserve pending documentation edits.
- [x] Ask for model access without reading secret values. User clarified the OpenAI-compatible API protocol, with configurable base URL, model and API key. The key will come later.
- [x] Compare model-configuration sketches against current evaluator usage.
- [x] Build and verify configuration, setup diagnostics and live-evaluation entrypoint.
- [ ] Run live model evaluation when model access is supplied.
- [x] Build and test standalone services and CLI while the user defers model access. Keep the live milestone and hosted promotion gates open.
- [x] Review, verify and update user-facing documentation.

## Throughput checkpoint

- Blocking first steps. The user selected an OpenAI-compatible interface, not a fixed provider. Base URL, model ID and credentials are required for real requests. Build independent local tooling while the key is deferred; do not mark live validation complete.
- Independent workstreams. Read-only grounding and design sketches use isolated outputs. Model configuration and evaluator changes share one implementation owner.
- Shared mutable state. Preserve existing documentation edits. Tests use per-test process environments and synthetic credentials.
- Smallest safe decomposition. One owner implements the coupled model/evaluator slice; parent owns docs and verification. The model setup and standalone developer stack share one implementation owner. Live evaluation and hosted promotion remain pending model access.

## Authorization

- Build and test local changes. No commit, push, deployment or browser UI is requested by this instruction.
- A provider choice is not a substitute for credentials. Live calls wait for configured model access and explicit task context supporting their use.
