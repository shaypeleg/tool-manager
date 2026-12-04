# Decisions and open questions

D01 through D20 record the product requirements. The engineering decisions below apply them to the first milestone. This record owns proposal status. The SDK and service are still designs.

## Accepted requirements

### D01. Support UTCP and MCP tools

The system started as a discovery layer for UTCP. The user expanded the scope to MCP discovery. The catalog and runtime should represent capabilities independently of their invocation protocol.

MCP is the discovery service's interface. UTCP and MCP are the first proposed executor adapters. Other adapters are outside the present scope.

### D02. Provide a reusable SDK and a discovery service

The user requested a reusable framework for the application-side tool manager. The system therefore has two main deliverables, a discovery MCP service and a tool runtime SDK embedded in agent applications.

The SDK owns discovery communication, selected-tool state, connections, updates, and execution. The model makes tool choices. The SDK carries out those choices within policy.

### D03. Expose tools according to the task

The user wants tight control over the tools the agent sees. The agent searches by task, inspects relevant descriptions, and selects a tool before requesting a connection.

The entire catalog should not be loaded into model context. Visibility also depends on caller permissions. Execution authorization is enforced independently of visibility.

### D04. Require human registration and version review

The user settled the update policy explicitly. New tools and changed versions become available after human review and publication.

If an upstream tool changes from `1.2` to `1.3`, the discovery service does not automatically adopt `1.3`. A human reviewer updates the catalog. Automated synchronization can report candidates or differences without publishing them.

This requirement covers the reviewed tool definition and connection configuration, including descriptions, schemas, permissions, and destination changes. A version label alone is insufficient to detect a changed definition.

### D05. Identify the approved version

The user's example distinguishes approved version `1.2` from a proposed `1.3` release. The catalog must identify the version a human approved rather than automatically follow the provider's latest release.

Version pinning applies to a catalog definition. Pinning a running implementation additionally requires an immutable package, container, or supported versioned provider endpoint. D13 defines how existing client connections behave after a human approves an upgrade.

### D06. Cache selected tools and connections in the application

The user requested that an established connection live in the agent application's memory or cache. The runtime retains the definition and connection handle for reuse.

D14 defines approval freshness, and D15 defines model exposure per task. E02 sets memory-only state for the first milestone. Cache eviction and provider credential expiry remain separate from catalog approval. The model's conversation history is not the connection store.

### D07. Defer provider data-use governance

The user explicitly removed ongoing provider data-use assessment from the current scope. The initial control is human-reviewed registration and version updates.

This does not mean provider behavior is verified. Remote behavior and terms can change without a new manual, schema, or version label.

### D08. Serve one team through a shared catalog

The user selected one team using a shared approved catalog for the first release. Multiple-organization isolation is not a first-release target. D17 and D18 define identity and application-policy requirements within the team.

### D09. Execute tool calls directly from the SDK

The user selected direct SDK-to-provider execution for the first release. The discovery service prepares approved connection information. The SDK executes native UTCP calls or downstream MCP calls.

A central execution gateway is outside the first-release scope. D11 defines credential sourcing. D14 defines approval freshness during normal use and discovery outages.

### D10. Keep the first release independent of a business workflow

The user did not require a particular business workflow, agent framework, or set of demonstration tools. A named customer pilot is not a prerequisite for the first release.

The billing fixtures in E04 exercise this milestone. Other workflows remain in scope for the reusable SDK.

### D11. Let the host application supply provider credentials

The host application supplies provider credentials to the SDK. The SDK obtains them through the application's credential provider and passes them only to the approved destination through trusted execution code.

The discovery service does not store or broker provider credentials in the first release. Credential-provider interfaces, supported authentication flows, and refresh behavior still need specification. Authentication to the discovery service is a separate concern.

### D12. Publish reviewed catalog files through an administrator

Humans review catalog files. An administrator deploys those reviewed files to publish tool registrations and approved versions. Agents cannot approve or deploy a catalog update.

A web administration UI and an administrative CLI are not first-release requirements. E04 uses JSON for the fixture catalog. Release tooling and the production file schema remain open.

### D13. Keep a connection's version until recreation

An existing SDK connection retains the version selected when it was created. Human approval of `1.3` does not retarget an existing `1.2` connection. Version selection runs again when the application recreates the connection.

Retention applies only while the selected version is available and permitted. A retired, unavailable, or unauthorized version fails without silently substituting a newer one. Selection rules for a recreated connection's explicit version or approved default still need specification.

### D14. Limit cached approval freshness to five minutes

The SDK can reuse an existing approved connection while its last successful approval check is less than five minutes old. At expiry, execution requires successful revalidation. If discovery is unreachable, new calls through that expired approval are blocked until revalidation succeeds.

The five-minute window starts at the last successful approval check, not at the beginning of an outage. The deadline controls admission of new calls and does not automatically cancel calls already dispatched. A received retirement, denial, or invalidation can restrict use earlier. Provider credential expiry and provider authorization remain independent checks.

### D15. Expose selected tools for the current task

Selected tools belong to the current task. At task end, the framework adapter removes their callable definitions from subsequent model requests. The runtime can retain reusable approved connections in its cache.

A cached connection does not itself authorize another task. A new task must select the tool and pass the applicable access and freshness checks. Removing a callable definition does not erase tool names or results from retained conversation history.

### D16. Finish running calls when retirement is learned

When the SDK learns that a tool is retired, it blocks new calls through that tool. An already-running call can finish and return its result. Retirement does not automatically trigger cancellation.

The SDK enforces the retirement as soon as it learns of it. Until the SDK learns a restriction, D14 bounds reuse of the previous approval. This policy does not revoke credentials held by independent clients outside the SDK.

### D17. Support the identity required by each tool

A tool can require a user identity or a service-account identity. The framework must support either requirement. The host application supplies the corresponding authorized credentials under D11.

An identifier alone is not proof of identity or permission. Provider identity requirements are separate from authentication to the discovery service. The identity-context and credential-provider interfaces still need specification.

### D18. Let applications define access for their use case

The SDK is a framework. Each host application supplies access policy appropriate to its use case. The framework does not impose one fixed application allowlist model on every integration.

Application policy operates within the administrator-approved catalog and provider authorization. The model cannot grant itself access. Discovery filtering and execution checks must apply the relevant trusted policy. E01 assigns ownership of each check. E04 defines fixture authentication. Production authentication and public callback signatures remain open.

### D19. Block the changed tool pending human review

If an advertised tool definition differs from its approved definition, block that changed tool pending human review and publication. Do not adopt the changed definition automatically, even if the provider retains its version label.

Other unchanged, approved tools can continue while they remain permitted, fresh, and operational. A tool mismatch alone does not block the entire catalog. A shared transport or provider outage can independently affect several tools.

### D20. Support remote providers in the first release

The user selected remote services for the first release. The SDK connects to remote UTCP APIs and remote MCP servers. Launching local commands, spawning local MCP processes, and installing provider executables are outside that release.

The SDK itself still runs inside the host application. E04 specifies the transports to try first. Release support depends on the tested integrations.

## Engineering decisions after review

### E01. Authorize visibility and execution at their respective boundaries

Discovery authenticates the caller directly or verifies a caller delegation from a trusted host. It enforces catalog visibility on search, direct description, and connection preparation, including requests by known ID. Model-supplied identity is never proof. Provider credentials stay in the host.

The SDK applies host policy before showing candidate metadata or allowing selection. At dispatch it checks task selection, caller-bound connection state, the exact approved version, and freshness. It validates arguments and asks host policy to authorize that caller, task, tool, version, and requested resource using those same arguments. Denial, missing context, or a failed authorization check stops dispatch. The provider independently authorizes its credential. A shared service account can have broader access than the caller.

Resolve only the required credential type for the reviewed destination. Reject destination overrides and unapproved redirects before forwarding credentials. Apply timeouts and response limits. Keep credentials out of model output and diagnostics. Do not retry an ambiguous write unless the provider supports safe idempotent retries.

### E02. Recheck catalog approval and advertised definitions separately

Revalidate catalog approval at discovery reconnect and before use at expiry. Enforce a learned restriction before admitting another call. Keep handles in memory initially and require fresh approval after process restart. D14 sets the five-minute bound. Custom catalog push is deferred under P03.

Where a provider advertises metadata, compare the selected definition with the reviewed definition at setup, on provider reconnect, and before further use after a supported provider tool-list change signal. As a fallback for missed or unsupported signals, repeat the comparison before dispatch if the last successful comparison is five minutes old. Track catalog and provider checks separately. Neither renews the other. Idle handles need no background polling.

A mismatch blocks the changed tool until human review and publication. A failed required metadata read blocks use until verification succeeds. A temporary read failure alone does not retire the tool. Apply the same comparison where a live UTCP manual is available. For a snapshot-only provider, only the reviewed call configuration is pinned.

### E03. Prove the framework integration before fixing the public API

Use one host, one framework, a reviewed file catalog, and one remote tool of each protocol. Demonstrate real model selection, resource authorization, expiry during an outage, and a definition change on an open connection. Implement one framework exposure mechanism. Defer a second mechanism until another integration needs it. Use observed selection accuracy, turns, tokens, and time to first correct result to settle P01.

### E04. First milestone defaults

**Approved for the prototype.** Use the following configuration for the [milestone checks](../tasks.md#first-end-to-end-milestone). The stack, exposure mechanism, discovery steps, and normalization rules are provisional until those checks pass. E01 authorization and E02 freshness and blocking rules are requirements for every run.

- **Host and transports.** Start with TypeScript on Node.js and the Vercel AI SDK. Use MCP Streamable HTTP for discovery and the remote MCP provider, and a reviewed HTTPS call template for UTCP. Pin library versions after verifying actual handshakes and calls.
- **Tools and catalog.** Put two read-only tools in one reviewed JSON file at explicit approved versions: a UTCP invoice lookup and an MCP billing-policy lookup. Use synthetic data, deterministic search, and in-memory handles. An invoice amount and a dispute deadline give the two tasks independently checkable answers.
- **Model interaction.** Return a permitted shortlist with enough detail for explicit selection. The SDK prepares the connection automatically, then exposes only the ready selected provider tool via a task-scoped dynamic tool. Start without a separate model turn for description. Revisit this flow if paraphrased prompts reveal selection errors or the framework cannot isolate tasks.
- **Fixture identity.** Discovery maps a distinct preconfigured test credential to each of two principals. The invoice provider has a separate service-account credential held by the host and shared for both callers. Keep all credential values outside the catalog. Both callers may select invoice lookup, but only one may read the test invoice. Missing credentials return control to the host without dispatch. Production login, credential flows, and public result types remain open.
- **Definition comparison.** Compare the selected tool's advertised description and schemas against the reviewed fields, plus HTTP method, destination, and argument mapping when advertised. Normalize JSON object key order while preserving values and array order. A key reorder alone must compare equal. A changed description, schema, or advertised call instruction blocks use pending review. Catalog permissions and credential requirements are reviewed separately and cannot be supplied or overridden by provider metadata.

## Proposal register

### P01. Use three agent-facing discovery operations

Search, inspection, and selection remain conceptual steps. The candidate SDK operations are `search_tools`, `describe_tool`, and `connect_tool`. E04 starts with descriptive search results and automatic SDK preparation after selection. E03 determines which operations need separate model turns. Any discovery operations exposed over MCP are custom tools.

### P02. Direct execution proposal resolved by D09

The user accepted direct execution for the first release. D09 records that decision. The SDK uses UTCP and MCP adapters; it does not route ordinary tool calls through the discovery service.

### P03. Combine notifications with expiry-based refresh

**Deferred.** Follow E02 for the first release. Add catalog push only if a deployment needs to learn restrictions sooner than the accepted five-minute window. Downstream provider change signals remain an input to definition verification.

### P04. Keep secrets outside model context

D11 resolves credential ownership for the first release. The host application supplies credentials to trusted SDK code. The model receives connection handles and tool definitions, without provider secrets.

The conversation corrected an earlier simplification. MCP does not imply that all credentials live on servers, and UTCP does not require secrets in model context.

### P05. Preserve an explicit client version selection

D13 resolves this proposal. Publishing `1.3` does not retarget an existing `1.2` connection. The application recreates the connection to select a different version. An unavailable `1.2` produces a failure rather than an automatic substitution.

### P06. Emit metadata-only audit events to a host callback

The user requested a proposal for audit logging. The proposed SDK exposes an optional host-supplied event callback. The host controls storage, access, retention, and export. The SDK does not require a logging service or create its own persistent audit store.

Proposed events cover discovery decisions, connection outcomes, execution start and completion, policy denials, definition mismatches, and retirement blocks. Fields include a timestamp, event type, request or call identifier, tool identity and approved version when known, catalog revision, duration when applicable, and a normalized outcome or reason code. An optional opaque principal reference supports attribution without requiring names or email addresses. An opaque task reference can correlate activity without recording the task text.

Events exclude credentials, authentication headers, raw connection handles, task text, argument bodies, result bodies, full URLs, and raw provider errors. Framework adapters and executors must construct these events from an explicit field allowlist. A host that separately records application payloads owns that additional behavior.

The default proposal lets calls continue if the callback fails. Callback delivery is best effort, with no guarantee of complete or tamper-proof auditing. A deployment requiring durable audit delivery before execution needs a separate host enforcement policy. Callback failure reporting must avoid recursive logging.

This proposal has not been accepted. Event schemas and delivery details remain engineering design work.

### P07. Resolve an explicit version before an approved default

At connection creation or recreation, an explicit version request selects only that exact approved version. If it is unavailable or not permitted, return an error without falling back to a default.

If the request omits a version, use the administrator-designated approved default for that tool. Do not infer a default from version ordering or the provider's latest release. If no default exists, or the designated version is unusable, return an error requiring an explicit valid selection or administrator action.

Record the resolved version in the connection handle. A subsequent change to the catalog default affects new or recreated connections, while existing connections follow D13. Human review governs changes to the designated default as part of the deployed catalog.

This is a proposal. Catalog validation rules and error schemas remain engineering design work.

### P08. Return missing credential setup to the host application

The proposed SDK asks the host credential provider for credentials matching the approved destination, tool requirements, and authenticated caller context. If they are missing or require interactive authorization, return `setup_required` to trusted application code. Do not mark the connection ready or dispatch the call.

The host owns login, consent, credential storage, and any interactive interface. The SDK does not launch login UI or collect secrets in chat. The host can supply credentials and retry connection setup, which repeats the applicable approval, identity, and policy checks.

Credential refresh also goes through the host provider. Noninteractive refresh can proceed there, but any new interaction returns control to the host. A service-account requirement does not silently fall back to user credentials, or vice versa. A policy denial remains a denial rather than a login prompt.

This is a proposal. Credential-provider result types, supported provider authentication mechanisms, and discovery authentication remain to be specified. SDK-managed interactive login is outside the proposed first-release scope.

## Open decisions by milestone

- During the prototype, verify E04 against both remote endpoints and inspect actual model requests at task boundaries. Record working dependency versions and retain or revise the provisional choices using the milestone results.
- After the prototype, settle P01 and the public SDK signatures, errors, and cache eviction policy. Keep P06 (audit callback), P07 (default-version selection), and P08 (interactive credential setup and public result types) open. Set latency targets after measuring representative workloads.
- Before a pilot, choose the deployment environment and operational owners. Demonstrate safe catalog publication and rollback according to the [build plan](../planning.md#before-a-team-pilot).

## Alternatives discussed

### Load every tool at startup

This would simplify registration in some agent frameworks. It conflicts with the goal of limiting model exposure and selecting capabilities by task.

### Automatically follow upstream releases

This would reduce administrative work. The user explicitly chose human-reviewed publication instead.

### Route every call through a gateway

A gateway can centralize credentials and enforce current policy at execution. It also becomes part of every request path. Direct execution leaves more connection and credential work in the SDK.

The user selected direct SDK execution for the first release. Gateway execution remains a documented alternative outside that release.

### Query discovery before every tool execution

Fresh metadata is useful, but another model step is unnecessary. The runtime can use cached definitions and perform machine-level checks and refreshes.

D14 permits reuse of an approval for less than five minutes, so an online discovery round trip is not required before every call. An expired approval requires revalidation. A learned restriction applies sooner.
