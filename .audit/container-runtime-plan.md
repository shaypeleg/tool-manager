# Container runtime verification plan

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

- [x] Ground current Containerfile, compiled CLI, role configuration, secret boundaries, and existing local tests.
- [x] Compare a minimal shell/container smoke command with a reusable Node behavior runner.
- [ ] Select a deployment target when the user replies. Target-dependent profile work waits for that choice.
- [x] Build the current image and verify both services, agent answers, caller isolation, readiness, secret injection, and shutdown.
- [x] Implement the reusable verification command. No production packaging fixes were needed.
- [x] Independently review, verify, and document results.

## Throughput checkpoint

- Blocking first steps. Commit and push the completed developer runtime. Check the existing local container engine and ground the configuration before implementation.
- Independent workstreams. Compare isolated packaging-verification sketches while the parent builds the current image. No shared source writers.
- Shared mutable state. One implementation owner owns packaging code. The parent owns documentation and the local audit trail. Test resources use unique names and temporary configuration. Never use or print actual local secrets.
- Smallest safe decomposition. Reuse the developer CLI, existing billing fixtures, and scripted model. Keep real-model and hosted promotion gates open.

## Scope

The user requested commit/push, then continued development. Local container build/test and a selected deployment profile are authorized development work. No remote deployment, paid model calls, browser implementation, or automatic follow-up commit/push. Preserve the unrelated untracked docs/mermaid-diagram.png.

## Design checkpoint

Grounding is recorded in /private/tmp/tool-manager-container-design/grounding.md. Candidate A favors one shell command and the fixture container as an isolated loopback anchor. Candidate B favors native Node subprocess capture and an explicit resource lease. Both use immutable image identity, fresh temporary credentials, named volumes, verified TLS and no external model access. The parent independently read both sketches in full. An independent inherited-model judge is evaluating the six criteria of behavior, cleanup, boundaries, depth, remote-engine feasibility and scope. No cross-model diversity is claimed.

The initial production image built successfully with Podman on local arm64, image1405e892d88e. Its compiled help command passed, default UID1000 was verified, and production assets exist without local secret or test-source paths. The full image behavior check remains pending.

## Synthesis decision

Choose candidate B native Node lifecycle. Graft A fixtures-as-network-anchor and reduce B to two volumes because the server certificate/key is already shared. The independent judge agreed. Keep client private-key exclusion and positive cleanup checks. Reject the extra anchor, third volume, generic container adapter, shell-plus-embedded-JSON assertion layer, and deployment-specific network rewrites. Implementation is one owned script and one npm command.

## Final evidence

The requested completed runtime was committed and pushed as658781e8df7263334db1ab8ea881519a90d1faa2, and GitHub main was checked at that exact commit. The subsequent container-verifier unit remains local.

The final checkout image19960aa91f48e0b46ea4fb963e8ecaf9b822efd9f70dea7f2fba54f81de31564 built successfully on local arm64. Parent invoked the shipped npmcommand and received verified for all six checkgroups plus positive cleanup. Parent SIGTERM during service setup exited143/interrupted with cleanupverified and zero owned containers or volumes. Parent invalidargs/missingimage/wrongimage/unavailableengine checks returned the expected fixed codes and cleanupverified. Syntax, typecheck, whitespace and46localdoclinks passed. The previous runtime source remains unchanged from its69passingtest verification.

The initial cleanup failure came from using unsupported volume-rm --ignore on the installed Podman version. The implementation now checks existence, removes present owned volumes, and verifies absence. Both exact experimental leftovers were removed. No broad prune or unrelated resource removal occurred.

Independent final audit found no material correctness, boundary, comment or suppression findings. It used a separate inherited-model context with no cross-model diversity. A general reviewer substituted for the unavailable comment-sicko role. No comment edits were needed.

Deployment-target selection is still pending. Real model access, remote deployment, hosted routing/behavior and serverless verification remain open. No paid model requests, remote deployment or further commit/push were performed.
