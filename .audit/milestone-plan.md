# First milestone implementation plan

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

- [x] Read the Principles section of poteto-mode.
- [x] Frame the milestone and verify the pre-change baseline.
- [x] Design the workflow and compare two architecture sketches.
- [x] Build and verify the catalog and network fixture path.
- [x] Build and verify the runtime and framework integration.
- [x] Run the behavioral suite and document measured limits.
- [x] Audit the decision trail and hand back.

## Throughput checkpoint

- Blocking first steps. Resolve protocol dependencies and agree on the domain model before implementation.
- Independent workstreams. Architecture sketches use separate temporary directories. One implementation owner controls coupled code.
- Shared mutable state. Provider fixtures have per-test state. Only the implementation owner writes application code.
- Smallest safe decomposition. One worker owns the new implementation because catalog, transports, and runtime share new types. Parent owns review and documentation.

## Authorization

- The initial implementation stayed local. The user has now authorized committing and pushing it. Opening a PR remains outside this request.
- Paid model calls stay unrun unless an existing authorized test setup is available.

## Acceptance checks

- Real discovery and provider MCP initialization over Streamable HTTP.
- UTCP manual and invoice requests over TLS with certificate verification enabled.
- Provider-observed invoice and policy results through the AI SDK.
- Discovery hides restricted metadata for search, describe, and prepare by exact ID.
- Host policy filters the shortlist and blocks direct selection.
- Denied callers, remembered handles, missing credentials, and failed authorizers dispatch no provider calls.
- Actual model requests contain only selection tools before setup and the selected ready tool afterward. Task end removes access.
- Input validation rejects destination overrides. HTTP and MCP redirects never forward secrets to another destination.
- Catalog expiry allows a call at 299 seconds and blocks at 300 during discovery outage.
- Revalidation learns retirement while already-dispatched calls may complete.
- Provider comparison is independent from catalog approval and normalizes object key order.
- Provider description, schema, UTCP method, URL, and mapping changes block use.
- MCP list change signals and missed-signal deadlines both trigger comparison.
- Temporary metadata failures block required verification without permanent retirement.
- Model-visible results and diagnostics exclude credential values and raw provider errors.
- Real-model paraphrase evaluation is runnable but remains unverified until authorized execution.
