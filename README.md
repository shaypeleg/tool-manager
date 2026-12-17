# Tool Server Manager

Tool Server Manager is a tool discovery service and prototype agent SDK. It helps an agent find suitable tools, connect to approved versions, and execute calls through UTCP or MCP.

The billing simulation includes five clients (IDs `456`–`460`) with four invoices each (IDs `123`–`142`). Invoice `123` retains its original USD 125.50 amount due. Ask “List all clients”, “List invoices for client 457”, or “List all invoices for all clients”. Invoice listing requires an explicit `customer_id`: a specific ID or `"all"`; omitting it is invalid. The client list provides names and IDs. Balances, invoice details and payment histories use the same simulation data. Payments remain simulations and do not change the fixture data.

**Local prototype.** The repository includes authenticated MCP discovery, a task-scoped runtime, standalone HTTPS billing fixtures, and a thin agent CLI with configurable OpenAI-compatible model access. SDK interfaces remain provisional. Live model selection measurements and pilot deployment remain outstanding.

The design documentation captures the discussion on December 4, 2026. [Decisions and open questions](docs/decisions.md) distinguish explicit requirements from working proposals. [Run the prototype](docs/run-prototype.md) for local commands and verification limits.

## Run locally or in Code Engine

`./deploy.sh` offers **Local (Podman)** or **Remote (IBM Cloud Code Engine)** in an interactive terminal. For scripts, use `./deploy.sh --target local --foreground` or `./deploy.sh --target remote`. The local target delegates to the existing WxO launcher and retains its options. The remote target reads the current backend settings from `.env` and cloud-specific settings from `.env.codeengine`; it does not rewrite the local backend configuration.

Code Engine setup uses an authenticated IBM Cloud CLI with the `code-engine` plugin and the existing WxO ADK profile. Copy `.env.codeengine.example` to `.env.codeengine` to choose a region, project, and app. Missing projects are created. Runtime credentials are stored in a scoped Code Engine secret, never in the source image. Build uploads contain only the required source folders and exclude environment files, private keys, and symlinks. The remote demo is public, scales from 0 to 1 instance, and uses temporary chat and registry state. Real API registration is disabled in this public mode; sample endpoint controls remain available. The existing local setup retains full registration support.

The remote deployment registers a separate `tool_manager_client_codeengine` external agent for observability, preserving the hosted billing demo agents and the configured WxO model. AI SDK model calls and MCP/UTCP runtime activities are exported together as OTLP traces. The browser remains public; the machine-to-machine external-agent endpoint uses a generated secret token. Prompts and replies are omitted from traces by default. Set `TOOL_MANAGER_TRACE_CAPTURE_CONTENT=1` in `.env.codeengine` to record them. Tracing identities, the remote URL, and generated credentials are saved in the ignored `.env.codeengine` file. Rotate any credential previously shared in chat.

View runs in WxO agent analytics under **Tool Manager client (Code Engine) → Conversations**. The script discovers tenant routing from the instance's existing model traces; if trace search is restricted, set `TOOL_MANAGER_WATSONX_TENANT_ID` from the instance's About page. A service key's account ID can differ from the instance owner's account ID.

Run `npm run web` for the browser chat at `http://127.0.0.1:8080`. Configure `TOOL_MANAGER_WATSONX_URL`, `TOOL_MANAGER_WATSONX_API_KEY`, and `TOOL_MANAGER_WATSONX_MODEL` in `.env`. The launcher starts local MCP discovery and HTTPS providers, then runs the client agent with WxO model inference and direct UTCP execution. Use `TOOL_MANAGER_START_SERVICES=0` to attach to existing services. Without model settings the chat remains a labeled local preview.

`npm run start:podman` builds the same browser/client stack in a container. Its discovery and provider state is persisted in `web-state`, with registrations in `tool-registry`. The legacy `--mcp local` flag additionally exposes a separate development service on the host. Native hosted-agent UUIDs are no longer used for browser execution; the WxO deployment scripts also maintain the standalone discovery demo.

`./start-wxo.sh` refreshes the hosted demo, switches the app configuration, and restarts the container. It checks the configured model gateway before deployment, reuses an unchanged MCP package, and publishes a new Live revision of the stable `tool_manager_billing_mcp_demo` agent against the selected toolkit. Once Live references are verified, it atomically updates the agent/toolkit pointers in `.env`. After the running app answers through the configured model, it decommissions the older billing demo agent and unused project MCP toolkits. Resources referenced by any other draft or published agent are retained. A failed deployment or app check prevents cleanup; rerunning the launcher retries it. Deployment state is stored in the ignored `.local/wxo-deployment.json` file.

Toolkit reuse requires all three discovery tools to be registered under the expected toolkit. If IBM reports background provisioning, the launcher waits and retries for about three minutes, plus API request time. A toolkit left empty by a failed package upload resumes that same upload; registered toolkits are never overwritten. Agent import and deployment stay blocked until readiness is confirmed.

By default, local containers keep running in the background after the launcher exits. Use `./stop-wxo.sh` to stop them. For a terminal session, run `./start-wxo.sh --foreground` (optionally with `--mcp local`); it follows the local service logs and stops the local containers when you press Ctrl+C. Saved data and the hosted WxO deployment are preserved in either case.

The stop script lists existing project containers first, so it also works when the optional local MCP container was never created or the project has already been stopped.

The browser uses `TOOL_MANAGER_WATSONX_MODEL` for inference, so changing a hosted agent UUID does not repair an unavailable model route. Choose a route advertised by `orchestrate models list --raw`. `/api/status` reports the running model and UTCP execution mode; model connection errors include a safe upstream HTTP status without returning credentials or upstream response bodies.

With Node.js 24.12 or later and OpenSSL installed, run the following commands from the repository root.

```sh
npm ci
npm start -- --scripted
```

The start command prepares missing local configuration, starts discovery and the fake providers, and opens an interactive client. Scripted mode needs no model key. Ctrl+C or EOF stops the client and its services. Use `npm start` after configuring a real model in `.env`. See the [developer run guide](docs/run-developer-stack.md) for prompt mode, caller selection, and separate service commands.

## Live flow visualization

The chat's Agent flow pane shows Agent, MCP discovery, and Tool endpoint. Actual client-runtime calls animate toward their destination and returns animate back. Labels show the operation and state, and the activity list retains call outcomes and elapsed time. UTCP calls bypass MCP, which is dimmed when it is outside the current flow. Motion pauses offscreen and respects reduced-motion preferences.

Each activity includes a runtime-supplied reason, such as refreshing expired discovery metadata or using a cached tool for direct execution. The call counter also shows total measured round-trip latency: the sum of discovery and tool call durations, excluding LLM processing and gaps between calls. Concurrent durations are added together; calls without a measured return remain explicitly unmeasured.

The browser uses the SDK agent loop with the configured WxO model gateway. MCP exposes `search_tools`, `describe_tool`, and `prepare_tool` for discovery and approved connection metadata. It exposes no execution service. The client validates permissions, reads a UTCP manual when present, and calls the selected HTTPS endpoint directly. Only call metadata enters the flow stream; arguments, result bodies, credentials and thinking content are excluded. Local preview uses an explicitly labeled simulated sequence. Existing JSON clients of `/api/chat` continue to work.

The browser admits only UTCP providers. Legacy MCP execution providers from the original SDK milestone are excluded from this browser flow. Registry changes trigger MCP tool-list notifications, which invalidate cached approvals before the next endpoint dispatch. The client also checks current registration exposure and caller permissions on every execution.

The runtime caches the visible catalog and approved connections separately for each caller, policy context and credential context. Different prompts are ranked against the cached catalog locally. A known tool with fresh approval and provider metadata calls its UTCP endpoint without repeating `search_tools`, `prepare_tool` or a manual fetch. Cache hits do not extend the five-minute freshness limits. MCP notifications and discovery reconnects invalidate catalog/approval caches; the next use refreshes them. Registry files are checked every 250 ms by both HTTP and stdio discovery servers, which send `notifications/tools/list_changed` to connected clients. The HTTP notification stream stays open beyond normal request deadlines and retries dropped connections twice, invalidating caches on reconnect. Ordinary requests and stream connection setup retain their timeouts. Expired metadata must be refreshed successfully before execution.

Cached calls still validate arguments, resolve credentials, check current local enablement and authorize the requested resource on every execution. Disabling or removing a tool blocks its next call immediately after the local registry save, including retained task handles, without waiting for MCP notification delivery. A request already dispatched may finish. Unexpected changes to an approved version remain blocked rather than being adopted automatically.

## Browser tool manager

**Register real APIs:** choose **UTCP manual URL** to load a manual, review its supported tools, select one and register it under a unique tool ID. Or choose **Enter endpoint details** and supply a tool name, description, HTTPS URL, GET/POST method, arguments JSON Schema, response JSON Schema, authentication and visible callers. Registration does not invoke the endpoint. Real endpoints join the same enable/disable/remove/restore flow and remain in the endpoint library after removal.

Use **Download manual** on a tool row to save its reviewed definition as a single-tool `.utcp.json` manual, including argument/response schemas, call mappings and configured authentication environment references. Downloads use the saved definition without contacting the provider, and remain available for disabled tools and saved entries in the endpoint library.

Authentication supports **None**, **Bearer token**, and **API key in a header**. Enter an environment variable name such as `PAYMENTS_API_TOKEN`, never the token itself. Store local values in the git-ignored `.env.tools` file, for example `PAYMENTS_API_TOKEN=your-token`. `npm run web`, `npm run agent`, `npm start`, and Compose load this optional file; restart the relevant processes after changing it. An SDK host must provide equivalent values in its credential resolver. Exports and bundles contain variable names only; configure values separately in any remote runtime. A manual's declared header authentication takes precedence over the form's fallback authentication. A private manual and its tool must share one credential configuration; a public manual can describe an authenticated tool.

GET maps URL placeholders and remaining scalar arguments to query parameters. POST maps URL placeholders and sends the remaining arguments as a JSON object. To send one nested argument as the body, enter its name in **JSON body argument**; other arguments then become query parameters. For example, declare `invoice_id` (string) and `payment` (object), use `/invoices/{invoice_id}/pay`, and set the body argument to `payment`. Failed POST requests are not automatically retried, and redirects are rejected.

This implementation accepts HTTPS GET/POST tools with object input and response schemas. Imported HTTP templates may also specify static non-credential headers and argument header mappings. Manual and tool URLs must share an origin. Unsupported methods, transports, schema features, OAuth/basic auth, literal secrets, and other unsupported templates are reported during import. Manual registration re-fetches and fingerprints the selected definition to catch changes since preview; subsequent provider checks retain the existing SDK freshness behavior. A direct definition has no provider manual to compare, so its saved definition is the authority.

Open `/tools` in the browser app (or run `npm run web` and open `http://127.0.0.1:8080/tools`). Registered UTCP tools can be enabled, disabled, or removed. The endpoint library always lists the fake UTCP endpoints and lets you register or restore them. The add form asks for an endpoint and a unique tool ID; it displays the exact arguments from the provider manual. Check date and simulated invoice payment are available to add. No real payments are made.

Changes persist in `.local/tool-manager.json`; set `TOOL_MANAGER_REGISTRY_FILE` to use another file. Local browser, discovery, and CLI processes must share this file. Podman Compose shares a dedicated `tool-registry` volume between web and local discovery. Removing or disabling a tool changes exposure, while the authenticated fixture endpoints and their manual remain available. Existing MCP tool registrations are unaffected.

Local discovery reads changes on each request, including requests in existing sessions. Disabled and removed registrations report temporary unavailability, so enabling or restoring works in the same SDK client without treating the tool as permanently retired. The developer host also checks exposure before each call. Other SDK hosts retain their normal approval refresh interval. The browser's scripted chat preview does not use discovery.

The separately hosted WxO agent requires an MCP bundle refresh. The existing `deploy/wxo/package-mcp.sh` captures the running browser's registry on localhost (using `TOOL_MANAGER_WEB_PORT`, default 8080), falling back to the host's local file when the browser is unavailable. Set `TOOL_MANAGER_REGISTRY_FILE` explicitly to package a particular registry, including one saved with **Export registry**. Reimport the bundle through the existing WxO workflow to publish it. Local edits do not change an already deployed agent.

## First release

The first release serves one team through a shared approved catalog. Tool calls execute directly from the SDK to remote UTCP APIs and remote MCP servers. Local commands and provider processes are outside the first release. A central execution gateway is outside the first-release scope.

The host application supplies provider credentials and use-case access policy to the SDK. Each tool can require user credentials or service-account credentials. An administrator publishes tools and versions by deploying reviewed catalog files. Existing connections retain their selected version until recreated, while that version remains available and permitted.

### WxO-hosted discovery for the cloud demo

Set `TOOL_MANAGER_DISCOVERY_MODE=wxo` when deploying to use the existing WxO-hosted MCP toolkit through three read-only workflow wrappers. Their definitions are in `deploy/wxo/discovery/`; import each with `orchestrate tools import --kind flow --file <file>`. The wrappers pin the existing toolkit's exact tool IDs. If that toolkit is replaced, update and reimport the wrappers before switching clients to it.

The client connects to the authenticated WxO `/v1/orchestrate/flows/mcp` endpoint and refreshes its IAM token automatically. The local MCP discovery listener is not started in this mode. Discovery failures fail closed rather than falling back to a different catalog. `/api/status` reports `discovery: "wxo-workflows"` and `endpointScope: "fixtures"`.

This mode supports the synthetic `alice` caller and only bundled fake UTCP definitions that match the hosted catalog. Returned URLs are verified and rebound to the client's own fixture service; remote metadata cannot choose a live execution destination or credential. Live registrations are excluded even if advertised by discovery. Cached execution still checks the local registry, credentials, arguments and resource permissions on every call, so disabling a tool blocks it immediately.

The currently pinned package matches Lookup invoice, Invoice details, Payment history and Account balance. List clients is absent from that package, and List invoices has a different input schema; both are left disabled in the deployed demo until the hosted catalog is refreshed and validated. As with other public-demo switches, their UI state resets on a server restart; the runtime's compatibility checks still prevent incompatible or live tools from executing.

Workflow MCP notifications and reconnects invalidate cached discovery. The packaged toolkit's internal registry notifications do not propagate through workflow calls: changes to that package require refreshing the wrappers, and unchanged approvals expire after five minutes. The cloud demo's local tool switches remain immediately enforced independently of those notifications.

Selected tools are exposed per task, while connections can remain cached. Cached approvals expire five minutes after their last successful check. The SDK blocks new calls after it learns a tool is retired, while already-running calls can finish.

An unexpected definition change blocks the changed tool pending human review. Other unchanged, approved tools can continue when permitted and fresh.

The billing examples exercise the design. They support invoice lookup and details, customer invoice listings, payment history, account balances, dispute policy and payment terms. See [billing tools and sample questions](docs/run-developer-stack.md#additional-billing-tools) for usage and existing-configuration updates. The SDK is intended for other workflows too.

## First milestone

The prototype uses TypeScript on Node.js with the Vercel AI SDK. A reviewed JSON catalog lists a UTCP invoice lookup and an MCP billing-policy lookup. The [milestone decision](docs/decisions.md#e04-first-milestone-defaults) sets the provisional stack, transports, and task-scoped tool flow. The first demonstration must return the correct result through each protocol, deny an unauthorized resource request before dispatch, enforce approval expiry during a discovery outage, and detect a changed provider definition on an open connection. The [build plan](planning.md) explains how selection accuracy, model turns, tokens, and time to first correct result will guide the SDK design.

## Motivation

An agent needs a starting point for discovering tools. Publishing an API description does not tell every agent where that description lives.

Configuring every provider separately also leaves each application responsible for credentials, tool exposure, connections, and updates. Sending a whole tool catalog to the model creates unnecessary context and exposes capabilities unrelated to the task.

The proposed system gives the application one discovery connection. The agent searches by task, inspects a shortlist, and requests access to a selected tool. A reusable tool runtime handles the repeated integration work.

The organization controls the catalog. A human registers tools and publishes approved versions. An upstream release never becomes available merely because it is newer.

## Two main components

- **Discovery service.** An MCP server exposes search, description, and connection preparation over an approved catalog. An administrator publishes reviewed catalog files separately from the discovery interface.
- **Tool runtime SDK.** A library inside the agent application handles MCP communication, selected tool definitions, connection state, credentials, protocol adapters, and execution.

The AI model chooses tools and arguments. The runtime performs network operations and enforces access. Credentials stay outside the model context.

The discovery interface uses MCP. A discovered tool can use UTCP or MCP independently of that choice.

## Read the design

- [Build and deployment plan](planning.md) defines release stages, catalog publication, staging, rollback, and pilot promotion.
- [Build iteration checklist](tasks.md) lists the milestone checks and the additional checks before a team pilot.
- [Developer runtime requirements](docs/runtime-requirements.md) distinguish implemented local tools from remaining live verification, hosting, and the optional browser viewer.
- [Run the developer stack](docs/run-developer-stack.md) covers local setup, service processes, inspection, model configuration, and CLI interaction.
- [Architecture and execution flow](docs/architecture.md) explain discovery, direct execution, and refresh.
- [Decisions and open questions](docs/decisions.md) record requirements, proposals, deferred scope, and unresolved choices.
- [Proposed SDK usage](docs/sdk-usage.md) explains application integration and the proposed agent-facing operations.
- [Considerations and prior research](docs/considerations.md) cover credential ownership, remote version limits, and existing projects.

## Current boundaries

Tools load on demand. Discovery returns relevant entries that the caller is allowed to see. Execution remains subject to authorization even when the model already knows a tool's name.

All registrations and version upgrades require human review. The SDK rechecks catalog approval at reconnect and expiry. Custom catalog push is deferred. Provider definition checks run independently.

Provider data-use policy assessment is outside the current scope. Manual catalog approval does not prove what a remote provider does with submitted data.

There is no selected third-party foundation yet. The earlier project survey identified candidates, but it did not demonstrate a complete fit through running tests.
