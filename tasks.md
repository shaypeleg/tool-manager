# Build checklist

The [build plan](planning.md) explains the sequence. A local prototype implements the protocol and runtime path. Unchecked items still require the stated evidence. Live model measurements and deployment are separate from deterministic fixture tests.

## First end-to-end milestone

- [x] From the Node.js host, complete discovery and billing-policy MCP handshakes over Streamable HTTP and a UTCP invoice request over HTTPS. Use the exact versions in the reviewed JSON catalog. Pin the library versions that complete both provider flows.
- [ ] Ask for the fixture invoice amount and the dispute deadline. Repeat with several paraphrases of each request. Include both permitted tools as plausible candidates and omit tool names from the prompts. Verify the selected version, the request observed at the intended provider, and the result returned through the framework. Record correct selections over attempts, turns, tokens, and time to first correct result for each task.
- [x] Search, describe, and request a restricted tool by its known ID using a denied discovery identity. Verify the service withholds restricted metadata. For a catalog-visible tool excluded by host policy, verify the SDK withholds it from the model and refuses direct selection.
- [x] Let two authenticated users select the same invoice tool backed by one service account. Allow only one user to read the fixture invoice. Count provider requests: one for the allowed lookup and zero for the denied lookup. Repeat the denied call using a remembered handle. Missing credentials or an unavailable authorizer must also prevent dispatch.
- [x] Inspect the actual model requests before setup, after setup, and after task end. Only the ready selected provider tool should become callable, and it must disappear at task end. Verify that a cached handle still requires selection and authorization in the next task. Attempt a destination override and an unapproved redirect. Check that neither can receive the credential and that model-visible outputs and diagnostics omit secrets.
- [x] Make discovery unavailable after a successful approval check. With a controlled clock, allow an otherwise permitted call at 299 seconds and block a new call at 300. Reconnect, revalidate, and confirm that a learned retirement blocks new calls while an already-dispatched call can finish.
- [x] Reorder JSON object keys and confirm the definition still matches. Change a reviewed description or schema on the open MCP connection without changing its version or the catalog. Exercise both a provider change signal and a missed signal followed by a call at the provider comparison deadline. Verify that the changed tool receives no call after detection and stays blocked pending human review. Execute the unchanged UTCP tool. Verify that fresh catalog approval cannot renew a stale provider comparison. A failed required metadata read must block use. Also check that changes to advertised UTCP method, destination, or argument mapping fail comparison.
- [ ] Use the observed agent runs to confirm or revise the single framework exposure mechanism and decide which discovery operations need a model turn. Record the choice in [decisions](docs/decisions.md) before stabilizing the SDK interface.

Local verification uses controlled TLS endpoints and the actual AI SDK with scripted replies. Run `npm test` and `npm run demo` to reproduce it. The live paraphrase evaluation and the resulting exposure-policy decision remain unchecked. See [Run the prototype](docs/run-prototype.md).

## Developer runtime

The [runtime requirements](docs/runtime-requirements.md) define scope and current status. Local developer tools can proceed while model access is pending. Synthetic tests do not complete the live model milestone or hosted promotion checks.

- [x] Provide standalone discovery and fixture entrypoints with documented addresses, ports, reviewed catalog configuration, and caller credentials. Verify both services run without model credentials.
- [x] Provide an agent CLI with prompt arguments and an interactive loop. Verify both fixture answers, selected exact versions, and safe failures with an explicit scripted model.
- [x] Provide one foreground start command for local setup, HTTPS service readiness, and the interactive or one-shot client. Verify EOF, interrupts, failures, occupied ports, custom CA trust, and paths containing spaces.
- [ ] Verify the configured real model returns both fixture answers through the standalone CLI.
- [x] Document start, stop, restart, health, logs, trusted configuration changes, and administrator-reviewed catalog updates. Keep publication unavailable to agents.
- [x] Load model and provider secrets through the host environment. Verify diagnostics omit secrets and application payloads. Keep actual environment files, generated credentials, and TLS keys ignored, with safe configuration examples.
- [x] Provide health and readiness checks, sanitized operational logs, and bounded shutdown with no abandoned sessions or listeners.
- [x] Add a non-root Containerfile and exclude actual environment files, credentials, and TLS material from the build context.
- [x] Build and run the local image. Provide a repeatable check of non-root execution, TLS, injected synthetic credentials, billing answers, caller denial, shutdown, and owned-resource cleanup. Verify interruption cleanup.
- [x] Start MCP discovery and billing fixtures alongside local browser chat in Podman Compose. Check TLS readiness and authenticate the test client against the running MCP service.
- [ ] Add a deployment profile for the chosen environment. Verify HTTPS routes and configuration injection, then run the behavior suite against deployed endpoints. Start with one persistent instance.
- [ ] If selecting serverless hosting, prove session routing, process lifetime, and HTTP streaming compatibility before declaring support.

See [Run the developer stack](docs/run-developer-stack.md). The local suite covers model configuration, Orchestrate token renewal, caller isolation, provider session cleanup, local startup, bounded shutdown, the browser chat API, and the WxO stdio billing toolkit. The hosted draft passed MCP discovery and execution for invoice lookup and dispute policy. The full live model evaluation and hosted caller authorization remain open.

### Browser chat and flow viewer

- [x] Provide local browser chat with a WxO native agent, synthetic Python billing tools, and a placeholder beside the chat for flow visualization.

- [ ] Provide an authenticated agent HTTP API for caller-scoped task status and results. Preserve task isolation and keep model and provider credentials in the host.
- [ ] Provide a thin browser viewer for answers, task status, selected tools and versions, available metrics, and safe errors. Verify that one caller cannot view another caller's tasks or restricted catalog metadata.

## Before a team pilot

- [ ] Run the milestone suite from a clean host with the packaged SDK. Include user and service credentials, schema rejection, timeouts and response limits, absence of an automatic retry after an ambiguous write, and a denied cross-user handle reuse.
- [ ] Publish a reviewed upgrade. Verify that an existing handle keeps its permitted exact version, that a missing version fails, and that an added upstream tool stays unavailable. With two approved tools on one MCP provider, change one definition and verify that the other remains usable.
- [ ] Verify that normal discovery credentials cannot publish. Reject an invalid candidate while continuing to serve the previous valid revision. Rehearse the [rollback procedure](planning.md#before-a-team-pilot) with a fresh client and verify that retired access stays blocked.
- [ ] Document the supported configuration, operational limits, and recovery steps. Review outstanding proposal decisions before exposing them in the public SDK. Reuse the same behavior suite for release verification.
