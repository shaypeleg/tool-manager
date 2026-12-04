# Watson Orchestrate configuration and verification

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

- [x] Save supplied credentials only in ignored private configuration and verify IBM authentication.
- [x] Verify authenticated model catalog, discover tenant default, and test real OpenAI function calling through raw HTTP and existing project AI SDK.
- [x] Compare a portable trusted model module with a built-in provider source.
- [x] Synthesize and implement the smallest renewable-token integration with synthetic tests.
- [x] Configure the actual module privately and exercise the local CLI against the real model and synthetic tools.
- [x] Independently review, run regression checks, document and remove temporary token files.

## Throughput checkpoint

- Blocking first steps. Authentication, route discovery and real SDK compatibility precede integration code. The parent alone handles actual credentials.
- Independent workstreams. Official SDK research and isolated design sketches are read-only. One implementation owner writes adapter and tests; parent owns private configuration, live checks and docs.
- Shared mutable state. Preserve the uncommitted local-start slice and unrelated diagram. Never copy user credentials into source, tests, examples, logs or audit. Each synthetic test owns its credential state and clocks.
- Smallest safe decomposition. Reuse the existing trusted-model module hook and installed compatible provider if selected. No dependency, daemon, remote publication or deployment.

## Evidence and scope

MCSPv2 token exchange, authenticated model catalog and an OpenAI function call returned 200. Existing project AI SDK also verified a function call with the tenant default groq/openai/gpt-oss-120b. The raw API key must be exchanged for a short-lived bearer token; a static token is insufficient for normal CLI use. Official IBM ADK commit 724d6af901cc77548917bd9c83488abc47cc367a confirms the gateway and auth paths.

The supplied endpoint/key are configured only in ignored .env, mode 0600. Live calls are limited to connection validation and local synthetic billing tasks. No email, production-tool action, deployment, commit or push is authorized. No forced tool-choice workaround will be added because ordinary SDK requests already work.

## Synthesis

Choose the portable trusted module, because the existing module hook and copied examples require no core configuration branch or container change. The independent judge agrees. Use the observed token/expires_in fields instead of speculative JWT parsing. Keep explicit model selection and existing private environment names. Preserve ordinary SDK payloads, exact destinations, single-flight renewal, per-waiter cancellation, fixed safe failures and bounded nonstreaming JSON. Reject the built-in provider branch and extra packaging work for this single integration.

## Final verification and decisions

The private configuration selects the portable model module and explicit model bedrock/us.anthropic.claude-sonnet-4-6. The actual endpoint and key remain only in ignored .env with mode0600. A changed-text scan found no copy of the supplied key. Temporary bearer-token/probe files were removed. No token is persisted by the module.

The tenant default Groq model passed a single function response but rejected reasoning_content in assistant history on the next turn. A recommended Sonnet model passed both complete tool flows with no SDK payload rewriting. Invoice used billing.lookup_invoice@1.2 and returned 125.50 USD; policy used billing.dispute_policy@1.0 and returned 30 days. Each took 3 model turns. A final configured npm start one-shot invoice also passed and closed both services with exit 0.

The full suite passes 88 tests, including 10 Watson tests. Typecheck/build/syntax/whitespace checks pass. Tests cover renewal, concurrent refresh, cancellation, failed renewal, 401 races, redirects, bounded bodies/timeouts, portable lazy setup, and decoded credential echoes. Independent review found a raw-byte duplicate-key leak into SDK error metadata. Canonical serialization of scanned JSON fixed it, and a regression checks raw/escaped credentials across nested error metadata. Re-review found no remaining material findings. Review used a separate inherited-model context with no cross-model diversity; a general comment reviewer substituted for the unavailable custom role. No comment or suppression changes were needed.

Model the Domain gave token expiry/concurrency one lease. Boundary Discipline confined keys to IAM and tokens to the exact gateway, with bounded sanitized output. Laziness Protocol reused the existing model-module hook and installed provider. Prove It Works and Test Behavior, Not Implementation required real multi-turn execution and the configured CLI rather than single-call compatibility alone.

Commit/push/PR steps are skipped because the request authorized configuration and testing. No remote agents, production tools or deployment were changed. The full six-paraphrase evaluation, SDK exposure decision, hosted profile, optional browser and pilot publication/rollback gates remain open.
