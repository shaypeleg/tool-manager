# Build plan

## First milestone: an agent finds and uses the right tool

Start the TypeScript host on Node.js with the Vercel AI SDK. Serve the reviewed JSON catalog through MCP Streamable HTTP. Use that transport for the billing-policy provider and call the invoice provider through its approved UTCP HTTPS template. Treat the [milestone defaults](docs/decisions.md#e04-first-milestone-defaults) as the configuration to prove. Pin the working library versions after the remote calls succeed.

Ask “How much is due on invoice 123?” and “How long do customers have to dispute an invoice?” Give each task both permitted candidates. Let the model select from their descriptions and the SDK prepare the selected version automatically. Register its dynamic tool only when ready. A successful run returns the expected fixture answer through the framework. Repeat with paraphrases to find out whether the shortlist gives the model enough information.

Build the shortest path through the system first: authenticate the caller, search the reviewed catalog, expose permitted candidates, select a tool, prepare the connection, authorize the requested resource, and call the provider. Reuse that path for the second protocol. Host the fixtures on controlled network endpoints and use synthetic data. Keep publication privileges separate from discovery credentials even in the example.

Use the [milestone checklist](tasks.md#first-end-to-end-milestone) to verify both successful tasks and blocked calls. Measure selection accuracy, model turns, tokens, and elapsed time from task submission to the first correct result. Record failures as failures. Use these observations to decide whether the model benefits from an explicit description step and which preparation steps the SDK can perform after selection. Set latency targets only after measuring representative tasks.

## Before a team pilot

Turn the demonstrated path into an installable SDK and a discovery service that a clean host can use. Document supported protocol and dependency versions, authentication, framework integration, and known limits. The host owner manages the embedded SDK, caller context, policy, and provider credentials. The catalog administrator deploys the reviewed bundle. Ordinary discovery clients have read access only.

Use one discovery instance initially. Validate a candidate bundle before activation. Reject invalid identities, definitions, destinations, version references, and unsupported transports. Publish a complete revision atomically. Keep its approved fingerprint, revision floor, and restrictions in administrator-controlled storage that survives a service rollback. After initial reviewed bootstrap, refuse readiness if the record is missing, inconsistent, or newer than the mounted bundle.

Rehearse image rollback against the current catalog, a reviewed catalog correction at a new revision, and SDK rollback with fresh handles. A rollback must preserve denials and retirements. Restoring access requires explicit review. Use separate staging credentials and run the reusable behavior suite against the packaged release before any pilot deployment. Select hosting, an operator, and a rollback owner when there is a deployment to plan.

## Verification during development

Run the tests affected by each change. Use direct assertions for policy and time boundaries, provider request counts for blocked calls, and the actual framework for model selection and exposure. Collect sanitized measurements from the same runs. Keep credentials, arguments, result bodies, and raw provider errors out of diagnostics.
