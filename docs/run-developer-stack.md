# Run the developer stack

Use Node.js 24.12 or later, npm, and OpenSSL. Run the commands from the repository root. The stack uses synthetic billing data and trusted development caller profiles.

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

Use the explicit [scripted model example](../examples/scripted-model.mjs) for the two billing fixture questions.

```sh
npm run agent -- --caller alice --prompt 'How much is due on invoice 123?' --model-module examples/scripted-model.mjs
npm run agent -- --caller alice --interactive --model-module examples/scripted-model.mjs
```

Answers are prefixed with "Scripted example" and token usage is unavailable. This exercises the CLI, discovery, and providers without contacting an external model. It does not measure model selection accuracy.

## Connect a model and ask a question

Configure `TOOL_MANAGER_BASE_URL`, `TOOL_MANAGER_MODEL`, and `TOOL_MANAGER_API_KEY` in the ignored `.env`. Use an HTTPS OpenAI-compatible Chat Completions endpoint that supports tool calling. See [model setup](run-prototype.md#measure-live-model-selection) for configuration rules and the custom model-module option.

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
