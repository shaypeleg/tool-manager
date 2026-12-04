# Local start command

### Feature

**You own the design. Plan, review, verify.** Delegate implementation. Stay in the lead.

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

- [x] Ground existing service/agent entrypoints, environment launcher, setup and CLI lifecycle.
- [x] Compare Node child supervision with in-process service hosting and synthesize.
- [x] Implement one start command, focused behavior tests, and documentation.
- [x] Drive the actual CLI for both tasks, failure/cleanup paths, and Ctrl+C.
- [x] Independently review the final changes and record verification.

## Throughput checkpoint

- Blocking first steps. Ground existing TLS trust and role environment boundaries before adding startup orchestration.
- Independent workstreams. Read-only design sketches use separate temporary files. One owner writes implementation and tests. Parent owns docs and audit.
- Shared mutable state. Preserve actual .env/.local setup and unrelated docs/mermaid-diagram.png. Only shut down processes this command started; leave occupied ports alone. Tests use unique temporary configurations.
- Smallest safe decomposition. Reuse existing initializer, service handlers/CLI, compatible model setup, and scripted model. No daemon, deployment, new dependencies, implicit paid calls, commits or pushes.

## Design decision

Choose B in-process services with one existingagentCLI child, because the existing close handles avoid reimplementing subprocessservice readiness and teardown. Graft A constructing agent environment/trust before spawn and checking stopstate after asynchronous work. Keep B immediate ownership of late service handles. The independent judge agreed. Reject the extra servicechildren, shell orchestration and a new daemon. Named StartOptions unions capture exclusive model/input/config choices. Model secrets remain out of service env objects.

## Final evidence and remaining gates

The final full suite passes 78 tests, including 9 focused starter tests. Typecheck, build, and whitespace checks pass. The parent drove actual npm start -- --scripted with both billing questions, observed versions 1.2 and 1.0, and confirmed Ctrl+C exit 130 and both service_stopped events. After the fixes, the parent drove the final command with fresh custom configuration on ports 56053 and 56054. It returned the literal invoice answer, exited 0 on EOF, and released both listeners. TCP probes returned ECONNREFUSED. Owned temporary configuration and test credentials were removed. Existing real .env/.local files and the unrelated diagram were preserved.

Independent review found two P2 issues. Readiness dropped the configured root CA, and URL.pathname encoded filesystem paths. Both were fixed. New regressions cover a root supplied only in model .env, signed service certificates, TCP listener closure, and an actual repository alias containing spaces. Re-review found no remaining material issues. A general reviewer substituted for the unavailable custom comment role. No comments or suppressions needed changes. Review used separate inherited-model contexts without cross-model diversity.

Model the Domain encoded exclusive options and owned handles. Boundary Discipline kept model values out of service inputs and prepared trust before spawning the agent. Laziness Protocol reused existing service handles and the agent CLI. Exhaust the Design Space compared subprocess and in-process alternatives. Prove It Works and Test Behavior, Not Implementation required actual CLI answers and cleanup. Separate Before Serializing Shared State isolated test setups and process ownership.

The commit, push, and PR steps are skipped because this request authorizes local implementation. The designs converged, so no contested-design escalation was needed. Live model evaluation awaits operator access. The hosting profile awaits target selection. The optional browser and pilot publication/rollback checks follow the existing plan.
