# Tool Server Manager

Tool Server Manager is a tool discovery service and prototype agent SDK. It helps an agent find suitable tools, connect to approved versions, and execute calls through UTCP or MCP.

**Local prototype.** The repository includes authenticated MCP discovery, a task-scoped runtime, standalone HTTPS billing fixtures, and a thin agent CLI with configurable OpenAI-compatible model access. SDK interfaces remain provisional. Live model selection measurements and pilot deployment remain outstanding.

The design documentation captures the discussion on December 4, 2026. [Decisions and open questions](docs/decisions.md) distinguish explicit requirements from working proposals. [Run the prototype](docs/run-prototype.md) for local commands and verification limits.

## Run locally

Run `npm run start:podman` for the browser chat at `http://127.0.0.1:8080` in the default remote mode. Add `-- --mcp local` to also run MCP discovery and the billing fixtures on your Mac. See the [developer stack guide](docs/run-developer-stack.md#run-the-mcp-server-in-podman) for inspection and test calls.

To refresh the hosted demo agent and rebuild local chat in one command, run `bash deploy/wxo/start.sh`. See [WxO deployment setup](docs/run-developer-stack.md#refresh-the-hosted-wxo-agent-and-local-chat).

With Node.js 24.12 or later and OpenSSL installed, run the following commands from the repository root.

```sh
npm ci
npm start -- --scripted
```

The start command prepares missing local configuration, starts discovery and the fake providers, and opens an interactive client. Scripted mode needs no model key. Ctrl+C or EOF stops the client and its services. Use `npm start` after configuring a real model in `.env`. See the [developer run guide](docs/run-developer-stack.md) for prompt mode, caller selection, and separate service commands.

## First release

The first release serves one team through a shared approved catalog. Tool calls execute directly from the SDK to remote UTCP APIs and remote MCP servers. Local commands and provider processes are outside the first release. A central execution gateway is outside the first-release scope.

The host application supplies provider credentials and use-case access policy to the SDK. Each tool can require user credentials or service-account credentials. An administrator publishes tools and versions by deploying reviewed catalog files. Existing connections retain their selected version until recreated, while that version remains available and permitted.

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
