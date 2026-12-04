# Proposed SDK usage

This guide describes the proposed SDK behavior. A local prototype now implements the core runtime. Follow [Run the prototype](run-prototype.md) for executable commands. This guide's examples remain conceptual, and no stable SDK package is published.

The first milestone uses a TypeScript host on Node.js with the Vercel AI SDK. Public SDK signatures and result types remain provisional. The [milestone decision](decisions.md#e04-first-milestone-defaults) records the defaults and the evidence needed to keep them.

## Prepare the application

Configure the approved discovery endpoint over MCP Streamable HTTP. For the fixture, supply a distinct discovery credential for each caller. The discovery service maps the credential to a principal. The host binds that authenticated caller and the current task to each SDK operation.

Load the reviewed JSON catalog in discovery. It names the UTCP invoice lookup and the MCP billing-policy lookup at exact versions. Configure the host credential provider separately. Both callers use the same downstream invoice service account, so host policy must authorize the specific invoice before the SDK sends the request.

## Search and inspect a capability

For “How much is due on invoice 123?”, deterministic search returns candidate summaries. Discovery filters by catalog visibility and the SDK applies host policy before exposing candidates to the model. The model explicitly selects an entry and version from the shortlist. Start with enough detail to select from the summaries. Add a model-visible inspection step only if prototype runs show what detail the model needs.

A proposed description response could contain the following fields:

```json
{
  "tool_id": "billing.lookup_invoice",
  "version": "1.2",
  "protocol": "utcp",
  "status": "approved",
  "description": "Retrieve an invoice by invoice ID.",
  "when_to_use": "The user needs details for a known invoice.",
  "input_schema": {
    "type": "object",
    "properties": {
      "invoice_id": {"type": "string"}
    },
    "required": ["invoice_id"],
    "additionalProperties": false
  },
  "connection": {
    "authentication_required": true
  }
}
```

The response describes authentication requirements without disclosing a token. The server can keep connection configuration separate from model-facing descriptions.

If a tool needs an identifier that the user has not supplied, the agent must obtain that identifier before execution.

## Connect to an approved version

After selection the runtime prepares access without another model turn. It checks task policy and asks the service for the reviewed connection configuration. The service checks catalog status and caller permission again. The runtime then establishes the actual direct connection.

Connection preparation can produce different outcomes:

- **Ready.** The adapter has the approved definition, credentials, and provider access needed for execution.
- **Setup required.** The application must complete login or supply an authorized credential through a secure interface.
- **Denied.** The caller lacks access or the selected version is unavailable, changed, or retired.

The final response schema for those states is unresolved. The runtime must not expose a callable selected tool as ready while setup remains incomplete.

Under proposed P08, `setup_required` returns to trusted host code. The host handles login or consent, supplies authorized credentials, and retries connection setup. The SDK does not open login UI or ask for secrets in chat. Connection setup repeats approval and policy checks. A policy denial does not trigger login or a fallback to another identity type.

A connection handle identifies the tool, exact version, authenticated caller, and runtime connection record. Cache reuse must also match the relevant policy and credential context. User A cannot reuse a handle as user B. The handle is not a raw API key or a transferable authorization grant.

For UTCP, the adapter prepares the approved native call template. For MCP, the adapter communicates with the provider and compares the advertised tool against approval. A detected definition mismatch blocks only the changed tool pending human review. Other unchanged, approved tools remain usable when their own checks pass.

## Execute a call

After connection setup succeeds, the model supplies arguments and the executor makes the call.

Before dispatch, the SDK validates the arguments and asks host policy whether the authenticated caller may perform this action in the current task, with this tool, exact version, and these arguments. For this example the policy decides whether the caller may read invoice `inv_123`, even if the provider credential can read every invoice. Denial or a policy error stops the call before the provider receives it. Dispatch also requires a matching task selection, scoped connection, and current approval and definition checks. The provider authorizes the credential independently.

The UTCP adapter constructs the native request from the approved call template. The MCP adapter sends `tools/call` for the approved downstream tool.

The result returns to the model through the framework adapter. An execution error remains an error. The model must not report that an invoice was retrieved when the provider refused the call.

## Integrate with an agent framework

Use task-scoped dynamic tools in the Vercel AI SDK for the prototype. Once setup succeeds, expose the selected provider tool with its reviewed schema on the next model request. At task end, remove it from subsequent requests and reject calls through remembered handles until selected again. Inspect the actual requests to verify this behavior before committing to the integration. The host controls retained conversation history.

Applications that already know the required capability can call the SDK directly without asking the model to search. The catalog approval and execution checks remain the same.

## Reuse and refresh

Reuse a ready connection while its definition and approval are fresh. Approval freshness lasts less than five minutes after the last successful approval check. An ordinary invocation within that interval does not repeat search, description, or model selection. A new task still needs its own tool selection and access checks, even when the underlying connection is cached.

Reconnect to discovery with a fresh catalog check. If discovery is unavailable at expiry, block new calls. Credential refresh never extends approval. Where live metadata is available, verify the provider definition on setup, provider reconnect, a supported provider tool-list change, and before dispatch at its own five-minute deadline. An unanswered required check blocks use. A mismatch blocks the tool pending reviewed publication. See [E02](decisions.md#e02-recheck-catalog-approval-and-advertised-definitions-separately).

If `1.3` is published, an existing `1.2` handle retains its version until the application recreates the logical SDK connection. An ordinary transport reconnect or credential refresh should preserve the handle's selected version. Under proposed P07, an explicit version takes precedence and must succeed as requested. If the version is omitted, use the administrator-designated approved default. An absent or unusable default causes an error. Neither case falls back to the provider's latest release. [D13](decisions.md#d13-keep-a-connections-version-until-recreation) records the accepted lifecycle policy.

Once the SDK learns that `1.2` is retired, it blocks new calls and allows calls already running to finish. It does not automatically cancel those calls or silently upgrade to `1.3`. Deprecation can produce a warning and a retirement date while `1.2` remains allowed.

## Handle failures

Return distinct failures for missing setup, denied access, stale metadata, definition mismatch, provider unavailability, and provider execution errors. Concrete error identifiers remain to be designed.

Refresh expired credentials through trusted application code. Do not ask the model to paste secrets into tool arguments or chat.

Do not automatically retry a write after a timeout unless the provider supports a suitable idempotency mechanism. The first request might already have completed.

Dispose of provider sessions and revoke local handles when the owning application session ends according to its lifecycle policy. The first milestone keeps handles in memory. After a process restart, repeat approval and credential checks before creating a new handle.
