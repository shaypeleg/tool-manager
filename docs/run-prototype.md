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

Pass `RuntimeOptions.limits` to change the default 10-second request timeout or the 1 MiB response limit. JSON responses have a total body limit. MCP event streams have a limit per event frame. The timeout also applies to notification-stream requests.

## Run the fixture tasks

```sh
npm run demo
```

The demo uses synthetic billing data and scripted model replies through the actual AI SDK. Discovery and the billing-policy provider communicate through MCP Streamable HTTP. The invoice provider serves a UTCP manual and a reviewed HTTPS call template.

The demo asserts an amount due of `125.50 USD` for invoice `123` and a dispute window of `30` days. Its JSON output includes exact selected versions and observed provider-call counts. Scripted token usage is reported as `null`.

Scripted replies verify framework execution. They do not measure a language model's ability to select a tool from a paraphrased request. Keep those results separate from live evaluation.

## Measure live model selection

Create a trusted ES module that default-exports your host's AI SDK `LanguageModel` or a gateway model ID. Configure that model's credentials in the host environment. The evaluator does not obtain credentials from the catalog or model arguments.

Supply the module when you intend to call that model.

```sh
npm run eval -- --model-module /absolute/path/to/model.mjs
```

The evaluator runs six invoice and dispute paraphrases. Both permitted provider tools are candidates for every task. The report includes exact observed selections, provider calls, selection accuracy, success rate, turns, available token usage, and time to the first correct provider result. Incorrect attempts remain failures and make the command exit with code `1`.

Selection accuracy counts attempts with one successful execution of the expected tool and version. Success also requires the expected provider-call counts, returned data, and a matching fixture-value pattern in the final answer. The pattern check is not a semantic answer grader. Reports omit task text, argument bodies, result bodies, and credentials.

Running `npm run eval` without a module prints usage and exits with code `2`. It does not call a model. The live evaluator has not been run as part of this implementation.

See the [prototype design](prototype-design.md) for task lifetime, connection reuse, and dispatch checks. The [milestone checklist](../tasks.md#first-end-to-end-milestone) includes the remaining live-model evidence.
