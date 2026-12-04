# Run the prototype

Use Node.js 24.12 or later and npm. The package is private, and its SDK interfaces are provisional.

## Install dependencies

From the repository root, run the following command.

```sh
npm ci
```

The lockfile pins the AI SDK, MCP SDK, schema validators, and TypeScript tooling.

## Check the implementation

Run the type checker.

```sh
npm run typecheck
```

Run the behavioral tests.

```sh
npm test
```

Build the TypeScript files.

```sh
npm run build
```

The test launcher requires `openssl` on your path. It creates temporary TLS credentials and starts a child Node.js process that trusts the test certificate authority. Certificate verification stays enabled. Tests bind local network ports, so the host must permit local server sockets.

Pass `RuntimeOptions.limits` to change the default 10-second tool-request timeout or the 1 MiB response limit. JSON responses have a total body limit. MCP event streams have a limit per event frame. The timeout also applies to notification-stream requests. The configured model connection has a separate 60-second timeout and a 1 MiB response limit.

## Run the fixture tasks

```sh
npm run demo
```

The demo uses synthetic billing data and scripted model replies through the actual AI SDK. Discovery and the billing-policy provider communicate through MCP Streamable HTTP. The invoice provider serves a UTCP manual and a reviewed HTTPS call template.

The demo asserts an amount due of `125.50 USD` for invoice `123` and a dispute window of `30` days. Its JSON output includes exact selected versions and observed provider-call counts. Scripted token usage is reported as `null`.

Scripted replies verify framework execution. They do not measure a language model's ability to select a tool from a paraphrased request. Keep those results separate from live evaluation.

## Measure live model selection

If `.env` does not exist, copy the safe [environment example](../.env.example) to `.env`. Keep the local file private with `chmod 600 .env`. Configure these values in that file or the process environment.

- `TOOL_MANAGER_BASE_URL` is the HTTPS prefix of an OpenAI-compatible Chat Completions API, including its API path such as `/v1`.
- `TOOL_MANAGER_MODEL` is a tool-capable model ID supported by that endpoint.
- `TOOL_MANAGER_API_KEY` is the credential for that endpoint.

The adapter appends `/chat/completions`. The base URL cannot contain credentials, query parameters, or a fragment. No provider or model is selected automatically. Model requests reject redirects rather than forwarding the credential.

Run the evaluator when you intend to use the configured model.

```sh
npm run eval
```

The command loads an optional project `.env` before starting its child process. Existing process environment values take precedence. Missing or invalid model configuration produces setup instructions and exits with code `2` before fixture connections or model requests.

For a custom integration, create a trusted ES module that default-exports your host's AI SDK `LanguageModel` or a gateway model ID. Supply its credentials through the host environment. The evaluator does not obtain credentials from the catalog or model arguments.

```sh
npm run eval -- --model-module /absolute/path/to/model.mjs
```

`TOOL_MANAGER_MODEL_MODULE` provides the same module path through the environment. An explicit `--model-module` wins over environment source selection. Without that flag, a module path cannot be combined with `TOOL_MANAGER_BASE_URL` or `TOOL_MANAGER_MODEL`. Resolve relative module paths from the current working directory. A module owns its provider configuration and credentials.

### Watson Orchestrate

The [Orchestrate model module](../examples/watsonx-orchestrate-model.mjs) exchanges an MCSPv2 API key for a short-lived bearer token and renews it before expiry. Configure the following values in the ignored `.env`.

```dotenv
TOOL_MANAGER_BASE_URL=
TOOL_MANAGER_MODEL=
TOOL_MANAGER_API_KEY=
TOOL_MANAGER_MODEL_MODULE=examples/watsonx-orchestrate-model.mjs
TOOL_MANAGER_WATSONX_URL=https://api.REGION.watson-orchestrate.ibm.com/instances/INSTANCE_ID
TOOL_MANAGER_WATSONX_API_KEY=YOUR_API_KEY
TOOL_MANAGER_WATSONX_MODEL=YOUR_TOOL_CAPABLE_MODEL_ID
```

Use the instance URL, not a chat path. The module derives `/v1/orchestrate/gateway/model/chat/completions` and uses IBM's fixed MCSPv2 token endpoint. Keep the durable API key in local or platform secret configuration. Bearer tokens stay in memory. The module supports the nonstreaming generation used by this prototype and preserves the standard SDK tool request body.

Run `npm start` for the interactive client or `npm run eval` for the six-case evaluation. `npm start -- --scripted` continues to use the explicit local example without reading model configuration.

### Evaluation results

The evaluator runs six invoice and dispute paraphrases. Both permitted provider tools are candidates for every task. The report includes exact observed selections, provider calls, selection accuracy, success rate, turns, available token usage, and time to the first correct provider result. Incorrect attempts remain failures and make the command exit with code `1`.

Selection accuracy counts attempts with one successful execution of the expected tool and version. Success also requires the expected provider-call counts, returned data, and a matching fixture-value pattern in the final answer. The pattern check is not a semantic answer grader. Reports omit task text, argument bodies, result bodies, and credentials.

The compatible API integration has been tested against a synthetic local HTTPS model endpoint. Authentication, model discovery, and both billing tasks through the project AI SDK have also passed live checks against an operator-supplied Orchestrate instance using `bedrock/us.anthropic.claude-sonnet-4-6`. The configured CLI returned the invoice answer and shut down successfully. The full six-case live evaluation remains a separate milestone check.

See the [prototype design](prototype-design.md) for task lifetime, connection reuse, and dispatch checks. The [milestone checklist](../tasks.md#first-end-to-end-milestone) includes the remaining live-model evidence.

See [Run the developer stack](run-developer-stack.md) for standalone services and CLI interaction. The [developer runtime requirements](runtime-requirements.md) distinguish current components from remaining live verification, hosting, and the optional browser viewer.
