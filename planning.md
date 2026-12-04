# Build plan

## First milestone: an agent finds and uses the right tool

Start the TypeScript host on Node.js with the Vercel AI SDK. Serve the reviewed JSON catalog through MCP Streamable HTTP. Use that transport for the billing-policy provider and call the invoice provider through its approved UTCP HTTPS template. Treat the [milestone defaults](docs/decisions.md#e04-first-milestone-defaults) as the configuration to prove. Pin the working library versions after the remote calls succeed.

Ask “How much is due on invoice 123?” and “How long do customers have to dispute an invoice?” Give each task both permitted candidates. Let the model select from their descriptions and the SDK prepare the selected version automatically. Register its dynamic tool only when ready. A successful run returns the expected fixture answer through the framework. Repeat with paraphrases to find out whether the shortlist gives the model enough information.

Build the shortest path through the system first: authenticate the caller, search the reviewed catalog, expose permitted candidates, select a tool, prepare the connection, authorize the requested resource, and call the provider. Reuse that path for the second protocol. Host the fixtures on controlled network endpoints and use synthetic data. Keep publication privileges separate from discovery credentials even in the example.

Use the [milestone checklist](tasks.md#first-end-to-end-milestone) to verify both successful tasks and blocked calls. Measure selection accuracy, model turns, tokens, and elapsed time from task submission to the first correct result. Record failures as failures. Use these observations to decide whether the model benefits from an explicit description step and which preparation steps the SDK can perform after selection. Set latency targets only after measuring representative tasks.

## Developer runtime after live evaluation

The [developer runtime requirements](docs/runtime-requirements.md) record the components, current status, and operational requirements for running the prototype. Only the agent needs an LLM. The existing evaluator starts local discovery and fake provider endpoints, so the first live test needs model configuration and credentials rather than external hosting.

The remaining live model checks stay open until the operator supplies model access. While credentials are deferred, build and test the local developer tools with synthetic model replies. Those tests do not complete the live milestone or justify SDK API stabilization and hosted promotion. Deliver the following units in order.

1. Add standalone entrypoints for discovery and the fake providers. Supply explicit endpoint, identity, catalog, and secret configuration.
2. Add a minimal agent CLI that accepts a prompt and supports interactive use. Document start, stop, restart, health, logs, configuration changes, and reviewed catalog updates.
3. Package a container and a deployment profile for the selected environment. Start with one persistent instance. Verify health, readiness, HTTPS routing, secret injection, shutdown, and the existing behavior suite against deployed endpoints.
4. Add an optional browser viewer backed by an authenticated agent HTTP API. Keep caller isolation and credentials in the host. Browser administration is outside this step.

OpenShift is a candidate container environment. Serverless support depends on verifying session routing, process lifetime, and HTTP streaming in the selected platform. Neither target is configured yet. These developer tools do not replace the publication and rollback checks required before a team pilot.

## Before a team pilot

Turn the demonstrated path into an installable SDK and a discovery service that a clean host can use. Document supported protocol and dependency versions, authentication, framework integration, and known limits. The host owner manages the embedded SDK, caller context, policy, and provider credentials. The catalog administrator deploys the reviewed bundle. Ordinary discovery clients have read access only.

Use one discovery instance initially. Validate a candidate bundle before activation. Reject invalid identities, definitions, destinations, version references, and unsupported transports. Publish a complete revision atomically. Keep its approved fingerprint, revision floor, and restrictions in administrator-controlled storage that survives a service rollback. After initial reviewed bootstrap, refuse readiness if the record is missing, inconsistent, or newer than the mounted bundle.

Rehearse image rollback against the current catalog, a reviewed catalog correction at a new revision, and SDK rollback with fresh handles. A rollback must preserve denials and retirements. Restoring access requires explicit review. Use separate staging credentials and run the reusable behavior suite against the packaged release before any pilot deployment. Select hosting, an operator, and a rollback owner when there is a deployment to plan.

## Verification during development

Run the tests affected by each change. Use direct assertions for policy and time boundaries, provider request counts for blocked calls, and the actual framework for model selection and exposure. Collect sanitized measurements from the same runs. Keep credentials, arguments, result bodies, and raw provider errors out of diagnostics.
