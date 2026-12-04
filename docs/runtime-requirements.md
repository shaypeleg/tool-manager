# Developer runtime requirements

These requirements describe a runnable test environment around the prototype SDK. They distinguish existing components from planned developer tools. The [build plan](../planning.md#developer-runtime-after-live-evaluation) defines their delivery order, and the [checklist](../tasks.md#developer-runtime) tracks completion.

## Components and current status

### Thin test agent

The agent core exists in [`runAgent`](../src/agent.ts). It accepts a prompt and an AI SDK model, selects an approved tool, and returns the answer, executions, and available metrics.

The standalone agent CLI accepts prompt arguments and interactive input. It binds a configured development caller profile and uses the existing runtime for selection and execution. Each prompt has its own task scope. These trusted test profiles do not implement production login.

### Discovery MCP server

The authenticated server handler exists in [`createDiscoveryHandler`](../src/discovery.ts). Search, description, and connection preparation operate over the reviewed catalog.

`npm run service -- discovery` is the standalone entrypoint. Configuration specifies the listening address, port, reviewed catalog, caller credential references, and TLS files. Startup validates required configuration. Discovery runs without an LLM key.

The [local MCP mode in Compose](run-developer-stack.md#run-the-mcp-server-in-podman) starts discovery and the billing fixtures in a non-root container with loopback HTTPS ports. A private volume holds its reviewed catalog, development certificate, and generated credentials. The [hosted WxO toolkit](run-developer-stack.md#run-mcp-billing-hosted-by-wxo) runs catalog discovery and synthetic billing execution over stdio.

### One model for the agent

The agent calls the LLM. Discovery uses deterministic search, and the fake providers return synthetic data. Neither requires another LLM.

The model connection uses an OpenAI-compatible Chat Completions API with tool calling. Its base URL, model identifier, and API key are host configuration. The compatible API format leaves the actual model provider configurable.

The built-in adapter uses `TOOL_MANAGER_BASE_URL`, `TOOL_MANAGER_MODEL`, and `TOOL_MANAGER_API_KEY`. Its tool-calling path has been tested against a synthetic HTTPS model endpoint. The live evaluator also accepts a trusted module exporting an AI SDK model or gateway model ID. Operator-supplied Orchestrate access has passed authentication, model discovery, and a real function call through the project AI SDK. The [Orchestrate module](run-prototype.md#watson-orchestrate) handles token renewal without changing the agent interface. The full live selection evaluation remains open.

The local live test needs Node.js, npm, OpenSSL, and model access. External hosting and a browser are not prerequisites. [Run the prototype](run-prototype.md#measure-live-model-selection) documents the existing evaluator.

### Fake tool endpoints

The [local fixtures](../test/fixture.ts) provide a UTCP invoice endpoint and an MCP billing-policy provider. The demo and evaluator start them with discovery on one temporary HTTPS listener and stop them afterward.

`npm run service -- fixtures` exposes the synthetic provider endpoints as a standalone process with a separate provider credential. The development host configures permitted and denied caller paths while both callers share that provider credential. Provider definitions remain separate from catalog approval.

These are developer-operated services. The SDK continues to call network endpoints and does not launch provider executables.

### Developer CLI

Package scripts cover tests, builds, the scripted demo, live evaluation, local initialization, service startup, catalog inspection, and the agent CLI. [Run the developer stack](run-developer-stack.md) documents the management workflow.

`npm start` prepares missing default configuration, starts both local services, waits for HTTPS readiness, and opens the configured agent. `npm start -- --scripted` selects the explicit no-key example. Prompt mode runs one task and exits. EOF, interrupts, startup errors, and client failures close the resources owned by this command. Existing listeners and configuration are preserved.

The CLI accepts a prompt argument or an interactive prompt loop and reports the answer, selected tool and exact version, available metrics, and safe failures. Missing model configuration produces setup instructions without requesting a key through the agent conversation. The explicit scripted-model example exercises both billing tasks without an external model.

The documented management workflow must cover the following operations.

- Start, stop, and restart discovery, fixtures, and the agent client. Ordinary process or container controls can provide these operations.
- Inspect service health, task outcomes, and sanitized operational logs.
- Inspect permitted catalog entries and selected versions for the current caller.
- Change model, endpoint, caller, and limit configuration through trusted host configuration.
- Apply reviewed catalog changes through administrator-controlled files and validation. Agents cannot publish catalog updates.

This workflow does not require a new background process supervisor or a catalog administration API.

### Hosting and operations

The [Containerfile](../Containerfile) defines a non-root service/client image. Local arm64 image build and execution have been verified with Podman. `npm run verify:container -- --image LOCAL_IMAGE` checks the actual image's HTTPS services, scripted billing answers, exact versions, caller denial, shutdown, and cleanup with fresh synthetic credentials. The client mount excludes the server private key. This check runs without external network access or a real model key.

Deployment profiles and hosted behavior checks remain planned. The first hosted test uses one persistent instance because current sessions and connection caches live in process memory. OpenShift is a candidate target supplied by the operator. The deployment target remains undecided.

Serverless support requires a demonstrated fit for session routing, process lifetime, and HTTP streaming. It is not assumed from the existing local tests.

The hosted environment must provide the following configuration and behavior.

- Explicit model, discovery, provider, caller, policy, and reviewed catalog configuration.
- Separate model keys, discovery credentials, and provider credentials through environment variables or platform Secrets.
- Trusted HTTPS endpoints and routing for the configured network services.
- Health and readiness checks. Readiness requires valid configuration and a valid catalog. Provider failures remain visible per operation.
- Shutdown that stops accepting work and closes sessions and sockets within a documented timeout.
- Sanitized operational logs for service lifecycle, tool identity, version, duration, and outcome. Logs exclude secrets, task text, argument bodies, result bodies, and raw provider errors.

The SDK audit callback remains the separate proposal P06 in the [decision register](decisions.md#p06-emit-metadata-only-audit-events-to-a-host-callback). These operational requirements do not settle that public API.

`dev:init` generates ignored local configuration, TLS files, and random service credentials. A separate ignored `.env` holds model connection values. Safe examples are available as [model environment](../.env.example), [service environment](../config/services.env.example), and [service configuration](../config/development.example.json) files. Initialization preserves existing setup and refuses inconsistent partial setup.

An external host and persistent database are unnecessary for the initial local live test. Durable catalog restrictions and rollback remain required before a team pilot under the [pilot plan](../planning.md#before-a-team-pilot).

### Browser chat and future flow viewer

The [local browser chat](run-developer-stack.md#run-the-browser-chat) uses one container for the frontend and its backend. The backend serves the page, holds local conversation state, and calls a native WxO agent with the configured Service ID. WxO runs the model, agent loop, and imported synthetic billing tools. The second pane reserves space for a flow viewer.

The future flow viewer needs authorized task status, answers, selected tools and versions, available metrics, and safe errors. An authenticated API must preserve caller and task isolation when that data is exposed. Model and provider credentials remain in the trusted host.

Catalog publication remains an administrator-controlled workflow. A browser administration UI is outside the first release.
