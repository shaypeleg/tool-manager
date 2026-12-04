# Run the developer stack

Use Node.js 24.12 or later, npm, and OpenSSL. Run the commands from the repository root. The stack uses synthetic billing data and trusted development caller profiles.

## Run the browser chat

With Docker Desktop running, build and start the local web container.

```sh
docker compose up --build
```

With Podman, use the launcher to start the existing default machine on macOS, then build and recreate the web container in the background. Recreating the web container clears its in-memory chat sessions.

```sh
npm run start:podman
```

The default `remote` mode uses `TOOL_MANAGER_WATSONX_MCP_AGENT_ID` when configured, with the basic WxO agent as the fallback. It stops the Compose project's local MCP container if one was running. Choose `npm run start:podman -- --mcp local` to run local discovery and billing services alongside the browser chat. In local mode the browser uses `TOOL_MANAGER_WATSONX_AGENT_ID` and the CLI exercises the local MCP path.

Podman Compose uses an installed Compose provider. Podman Desktop can set one up under **Settings → Resources → Compose**. If you have yet to create the macOS VM, run `podman machine init` once. The launcher uses the project's rootful connection on macOS by default. Set `CONTAINER_CONNECTION` to select a different connection.

Open `http://127.0.0.1:8080`. Set `TOOL_MANAGER_WEB_PORT` when starting to use a different local web port. The chat and API share one container. To stop the stack on macOS with the default launcher settings, run `CONTAINER_CONNECTION=podman-machine-default-root podman compose down`. For a quick web-only run without containers, use `npm ci` and `npm run web`.

The web backend serves the page, keeps short conversations in memory, and exchanges the local Service ID key for a WxO token. The browser sends messages to the local backend. The backend calls the configured native agent on WxO, where the agent loop, model, and imported Python fixture tools run. Leave `TOOL_MANAGER_WATSONX_AGENT_ID` blank for the labeled local preview.

Each browser conversation keeps a separate native WxO thread. The backend sends its thread ID in the `X-IBM-THREAD-ID` request header and submits only the new user message; WxO retains the earlier messages and tool results. This lets follow-ups such as “check account balance for this customer” and “what is due for this invoice?” use the IDs already established in the chat. A bare ID can answer a preceding clarification. The local preview resolves these same follow-ups from its stored transcript. Starting a new chat clears the context. Local sessions expire after 30 minutes without a successful turn, and refreshing the page or restarting the web backend starts a new conversation.

The demo assets are in [`deploy/wxo`](../deploy/wxo). The configured tenant's draft agent, `tool_manager_billing_demo`, answered both billing questions through the web API. To install the demo in another tenant, use a WxO account allowed to import tools and agents and run `bash deploy/wxo/import.sh ADK_ENVIRONMENT`. Put the agent UUID in `TOOL_MANAGER_WATSONX_AGENT_ID` in `.env`, then recreate the container. The instance URL and Service ID key come from `TOOL_MANAGER_WATSONX_URL` and `TOOL_MANAGER_WATSONX_API_KEY` at runtime.

The flow pane is a placeholder. The native demo calls the synthetic billing tools inside WxO. Local MCP discovery and tool execution can be tested separately through the developer CLI.

### Run the MCP server in Podman

Local mode starts an `mcp` container alongside the web app. It exposes MCP Streamable HTTP discovery at `https://127.0.0.1:8443/discovery` and HTTPS billing fixtures on port `8444`, including the MCP provider at `/policy`. Both ports bind to the host's loopback interface. On its first start, the container creates development TLS files, random caller and provider credentials, and a copy of the reviewed catalog in the `mcp-state` volume. Restarts reuse that state. The service runs as a non-root user and needs no WxO or model credentials.

On macOS with the launcher's default connection, export `CONTAINER_CONNECTION=podman-machine-default-root` before using `podman compose` directly. To start just MCP or check its state, run:

```sh
podman compose --profile local-mcp up --build --detach mcp
podman compose --profile local-mcp ps
podman compose --profile local-mcp logs mcp
```

Inspect the authenticated catalog and run a scripted billing request from inside that container:

```sh
podman compose --profile local-mcp exec -T mcp env NODE_EXTRA_CA_CERTS=.local/tls/certificate.pem \
  node --env-file=.local/services.env /app/dist/scripts/development.js inspect --caller alice

podman compose --profile local-mcp exec -T mcp env NODE_EXTRA_CA_CERTS=.local/tls/certificate.pem \
  node --env-file=.local/services.env /app/dist/scripts/development.js agent \
  --caller alice --model-module /app/examples/scripted-model.mjs \
  --prompt 'How long can customers dispute an invoice?'
```

Use `podman compose --profile local-mcp stop mcp` to release those ports while keeping the volume. Use the same profile with `podman compose down` to stop both containers. The standalone `npm start -- --scripted` stack uses the same default ports, so stop one stack before starting the other. The volume's reviewed catalog and development credentials persist when the image is rebuilt.

### Refresh the hosted WxO agent and local chat

Set `TOOL_MANAGER_WATSONX_ADK_ENVIRONMENT` in the ignored `.env` file to your ADK profile name. Use `orchestrate env list` to find the name. Run the project launcher:

```sh
bash deploy/wxo/start.sh
```

The local `./start-wxo.sh` shortcut runs the same command and is Git-ignored. Either launcher accepts an optional ADK profile name and `--mcp local|remote`. If `TOOL_MANAGER_WATSONX_MCP_AGENT_ID` is set, remote mode refreshes the hosted toolkit and its draft agent, then starts the browser app. Otherwise, the launcher refreshes the basic agent and publishes that agent to **Live**, as before. Local mode refreshes the basic agent and includes the local MCP container.

The ADK login uses `TOOL_MANAGER_WATSONX_API_KEY` from `.env`. The credential needs permission to import tools and publish agents. The browser backend uses the same key and the configured agent UUID. Use `npm run start:podman` when only the local web app needs a refresh.

### Run MCP billing hosted by WxO

WxO supports starting a packaged MCP server over stdio. IBM calls this a local MCP toolkit because it runs next to the WxO MCP client. For a separately hosted HTTP service, WxO can instead register a reachable Streamable HTTP URL. [IBM guide to adding MCP tools](https://www.ibm.com/docs/en/watsonx/watson-orchestrate/base?topic=server-adding-mcp-tools-single-agent).

The versioned `tool_manager_billing_mcp_*` toolkit exposes `search_tools`, `describe_tool`, and `run_tool`. It reuses the reviewed catalog and TypeScript billing fixtures. The agent passes an approved tool ID and exact version to `run_tool`, which validates the input and output schemas. The seven tools execute inside the WxO process against synthetic data. The toolkit uses a fixed demo identity and has no provider URLs or credentials in its tool results. A production rollout still needs a mapping from authenticated WxO users to the project's caller policy.

Create or refresh the toolkit and its draft agent, `tool_manager_billing_mcp_demo`, using your configured ADK profile:

```sh
bash deploy/wxo/import-mcp.sh
```

WxO rejects uploading a second package under the same toolkit's tool names. The launcher creates a toolkit per package revision and attaches it to the same draft agent. An unchanged package reuses its registered toolkit. For a new tenant, put the imported draft agent's UUID in `TOOL_MANAGER_WATSONX_MCP_AGENT_ID` in `.env`. Run `npm run start:podman` to connect the browser or `./start-wxo.sh` to refresh the toolkit and start the browser together. The configured WxO tenant has been verified with actual MCP discovery and execution for invoice lookup and dispute policy.

## Start from one terminal

After installing dependencies with `npm ci`, start the local stack without a model key.

```sh
npm start -- --scripted
```

The first run creates missing default local configuration, TLS files and synthetic credentials. Existing files are preserved, and partial setup is refused. The command starts discovery and fake providers, checks HTTPS readiness, and opens the interactive agent as Alice. Try asking how much is due on invoice 123 or how long customers have to dispute an invoice. Scripted answers are explicitly labeled.

Use Ctrl+C or EOF to close the client and the services started by this command. Startup and client failures also trigger cleanup. An occupied port causes startup to fail without stopping the existing listener.

To submit one prompt and exit, use the following command.

```sh
npm start -- --scripted --prompt 'How much is due on invoice 123?'
```

After configuring the model connection in the ignored `.env`, use `npm start` for the real-model interactive client. The default caller is `alice`. Use `--caller bob` to test caller authorization, `--model-module PATH` for a trusted model module, or `--config PATH` for existing custom configuration. Use `--help` for the supported options. Scripted mode does not load model `.env` configuration.

The separate service and agent commands below remain available when you want independent process control.

## Initialize local configuration

Install the pinned dependencies.

```sh
npm ci
```

Generate local configuration, TLS material, and random service credentials.

```sh
npm run dev:init
```

Initialization preserves existing files. Git ignores the actual `.env` and generated `.local/` directory. The [model environment example](../.env.example), [service environment example](../config/services.env.example), and [service configuration example](../config/development.example.json) contain safe templates.

The default service configuration is `.local/development.json`. Generated service credentials are in `.local/services.env`. Model connection values belong in the separate `.env` file.

## Start the services

Start the fake providers in one terminal.

```sh
npm run service -- fixtures
```

Start discovery in another terminal.

```sh
npm run service -- discovery
```

The defaults are `https://127.0.0.1:8444` for providers and `https://127.0.0.1:8443` for discovery. Both service roles run without a model key.

The launch commands load the service environment before starting the Node child process. This makes the generated CA available during TLS initialization. Certificate verification stays enabled.

## Inspect service and catalog access

```sh
npm run inspect -- --caller alice
npm run inspect -- --caller bob
```

Inspection reports service health and the caller's permitted catalog without loading a model. The example host lets both callers select invoice lookup, but only Alice may read invoice `123`.

Check readiness directly with the generated CA.

```sh
curl --cacert .local/tls/certificate.pem https://127.0.0.1:8443/readyz
curl --cacert .local/tls/certificate.pem https://127.0.0.1:8444/readyz
```

## Try the CLI without a model key

Use the explicit [scripted model example](../examples/scripted-model.mjs) for the billing fixture questions.

```sh
npm run agent -- --caller alice --prompt 'How much is due on invoice 123?' --model-module examples/scripted-model.mjs
npm run agent -- --caller alice --interactive --model-module examples/scripted-model.mjs
```

Answers are prefixed with "Scripted example" and token usage is unavailable. This exercises the CLI, discovery, and providers without contacting an external model. It does not measure model selection accuracy.

## Additional billing tools

The local catalog and the WxO demo assets include five additional read-only capabilities. All amounts and dates are synthetic. Sample invoice `123` belongs to customer `456`: total `200.00 USD`, paid `74.50 USD`, outstanding `125.50 USD`.

- `billing.invoice_details` (UTCP): status, issue date, due date, total, paid and outstanding amounts. Try “Show details for invoice 123”.
- `billing.list_invoices` (UTCP): customer invoices, their status and due dates. Try “List invoices for customer 456”.
- `billing.payment_history` (UTCP): received amounts, dates and payment IDs. Try “Show payment history for invoice 123”.
- `billing.account_balance` (UTCP): outstanding customer balance and open invoice count. Try “What is the account balance for customer 456?”.
- `billing.payment_terms` (MCP): days from issue until due and accepted methods. Try “What are the payment terms?”.

Each new capability starts at version `1.0`. Both caller profiles may select them, but only Alice has access to invoice `123` and customer `456`. Bob can read general policy and terms. Customer resource access requires an explicit `customerIds` allowlist; older caller configurations default to no customer access. Allowing a customer grants access to their invoice listing and aggregate balance. The original invoice lookup and dispute-policy contracts are unchanged.

Fresh `dev:init` setups include the new catalog entries and allowlists. Existing `.local` setups are intentionally preserved: merge the five new entries from `catalog/reviewed.json` into your configured catalog, replacing only the placeholder fixture origin with your configured `fixturesUrl`; advance the catalog revision and add the desired `id`/`version` pairs to caller `allowedTools`. Add `customerIds: ["456"]` to Alice when granting sample customer access. Keep Bob's customer allowlist empty. Preserve custom policy, secrets, listener settings and TLS files, then restart the services and client. The [example configuration](../config/development.example.json) shows the complete defaults.

The browser preview answers these same sample questions without credentials. To enable them on a hosted native WxO agent, review and reimport the updated `deploy/wxo` assets using the existing import command above. Updating repository files does not modify the hosted agent.

## Connect a model and ask a question

Configure `TOOL_MANAGER_BASE_URL`, `TOOL_MANAGER_MODEL`, and `TOOL_MANAGER_API_KEY` in the ignored `.env`. Use an HTTPS OpenAI-compatible Chat Completions endpoint that supports tool calling. See [model setup](run-prototype.md#measure-live-model-selection) for configuration rules and the custom model-module option.

For Watson Orchestrate, use the [Orchestrate module configuration](run-prototype.md#watson-orchestrate). It exchanges the durable API key for bearer tokens and renews them automatically.

Submit one task.

```sh
npm run agent -- --caller alice --prompt 'How much is due on invoice 123?'
```

The fixture answer is `125.50 USD`. The policy question is "How long do customers have to dispute an invoice?", with a fixture answer of `30` days.

Start an interactive client.

```sh
npm run agent -- --caller alice --interactive
```

Each nonempty line starts a separate task. The runtime can reuse caller-bound connections, but each task still selects and authorizes its tools. Use EOF or Ctrl+C to close the client.

Missing model configuration prints setup instructions. Local service startup and inspection remain usable while the real model key is unavailable. Synthetic model tests do not complete the live evaluation milestone.

## Change configuration and stop processes

Use `--config PATH` to select another service configuration. File paths inside that configuration resolve relative to the file. Secret references resolve from the host environment.

Change host settings through configuration. Review catalog changes as an administrator and validate the configuration before restarting the affected services. Restart the agent to recreate its cached connections when testing a reviewed change. No agent-facing catalog publication operation exists.

Validate each service role without binding a listener.

```sh
npm run service -- discovery --check
npm run service -- fixtures --check
```

Services run in the foreground. Use Ctrl+C or SIGTERM to stop a process, then run the same command to restart it. Service diagnostics go to stderr as sanitized metadata. Agent answers are intentional caller-facing output.

For automation, use `npm --silent run agent` with `--json` to omit npm's command banner. Help is available through `--help` on each command.

The [requirements](runtime-requirements.md) distinguish this development stack from pilot deployment, durable catalog publication, and the optional browser viewer.

## Build the container image

The [Containerfile](../Containerfile) defines a non-root service/client image. When a local container engine is available, build it with the following command.

```sh
podman build -f Containerfile -t localhost/tool-manager:dev .
```

The image requires operator-provided configuration, readable TLS mounts, and runtime secrets. Actual `.env`, local credentials, and TLS files are excluded from the build context. A deployment profile and hosted behavior checks remain outstanding. Local image checks do not prove serverless support.

## Verify the built image

A running Podman engine is required. On macOS or Windows, start an existing Podman machine before this check. The verifier does not start a VM, build or pull an image.

After building the image, run the repeatable verification command.

```sh
npm run verify:container -- --image localhost/tool-manager:dev
```

The command resolves the local image to its immutable ID and runs discovery, fake providers, and CLI clients with fresh synthetic credentials. Their shared loopback network has no external access or published host ports. TLS verification stays enabled. A temporary setup container prepares named volumes; application containers retain the image's non-root user, and clients receive the public CA without the server private key. The command never reads the project's actual `.env` or `.local` setup.

Checks cover compiled assets, image identity, readiness, permitted catalog entries, both scripted billing answers and exact versions, Bob's denied invoice request, safe diagnostics, bounded service shutdown, and cleanup. A failed check or cleanup returns a nonzero exit code. The verifier removes only its own containers, volumes and temporary files. It preserves the image and leaves engine management to the operator.

This checks the local image with a scripted model. Real-model evaluation, a deployment profile, hosted HTTPS routing and behavior, and serverless compatibility remain open.
