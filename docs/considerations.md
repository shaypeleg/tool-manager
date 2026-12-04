# Considerations and prior research

This document records engineering limits and research from the conversation. It does not add implementation commitments to [the decision record](decisions.md).

## Version pinning and remote behavior

An approved catalog snapshot can pin a description, schema, call template, destination, and version identity. The runtime can detect a different advertised definition.

That snapshot cannot preserve a remote implementation. If a provider changes behavior behind the same URL, the catalog hash can remain unchanged. Preserving executable `1.2` requires a supported versioned endpoint or an immutable package or container that the operator controls.

If a provider no longer serves `1.2`, storing its old schema does not keep that version operational. The runtime must report the failure instead of substituting `1.3`.

## Credentials and authorization

The first release uses direct SDK execution with provider credentials supplied by the host application. The discovery service does not store or broker provider credentials. The [milestone fixture](decisions.md#e04-first-milestone-defaults) uses a separate discovery credential for each test caller. Production authentication and the public credential-provider interface remain open.

For direct execution, a trusted credential provider in the agent application supplies destination credentials to the executor. The destination remains responsible for validating those credentials.

A gateway was discussed as an alternative outside the first-release scope. With that alternative, the application would authenticate to the gateway, which would obtain downstream credentials and forward calls.

Protected HTTP MCP servers use an authorization flow in which a client obtains tokens and a server validates tokens intended for its resource. UTCP uses the underlying tool's authentication mechanisms. Neither protocol requires credentials in the model context. [MCP authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization) and [UTCP security](https://www.utcp.io/security) describe these responsibilities.

A discovery credential is not automatically valid at a downstream provider. A gateway must maintain the intended token audience boundaries. MCP guidance explicitly rejects unsafe token passthrough. [MCP security guidance](https://modelcontextprotocol.io/specification/latest/basic/security_best_practices)

The required downstream identity depends on the tool. It can be a user identity or a service-account identity. The host application supplies use-case access policy. The framework applies that policy within catalog approval and provider authorization. An identifier supplied by the model is not proof of identity.

Search filtering controls exposure. Execution checks control use. Both are needed. An agent can remember a tool name after it disappears from a shortlist. Cached connections must be isolated by authenticated caller, tool version, and relevant policy and credential context.

## Authenticity and changed definitions

Recommended controls include approved publishers, approved destinations, HTTPS validation, definition integrity checks, and version-specific remote endpoints where the provider supports them.

Review provider metadata as external content. A tool description cannot grant permissions, select another destination for a credential, or approve its own replacement.

Reviewing an MCP server should approve a defined subset of tools. A provider's added tool stays unavailable until a human publishes it in the catalog.

Publisher authentication proves who published an entry. It does not prove safe behavior. The [MCP Registry trust model](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/about.mdx) makes that distinction.

## Notifications, expiry, and revocation

With direct execution, a retirement can take the remainder of the five-minute approval window to reach a disconnected SDK. Once learned, it blocks new calls. A call already dispatched may finish. Revocation of credentials held by other clients belongs to the provider.

An unchanged catalog revision says nothing about changes at a remote provider. A tool-list change signal can prompt a new comparison, but a client can miss it. [E02](decisions.md#e02-recheck-catalog-approval-and-advertised-definitions-separately) specifies when each check is due and what happens if it fails.

## Registration workflow boundaries

Automated collection was discussed before the human approval requirement was settled. It is optional. It can prepare a candidate, compare metadata, or report an observed difference.

It cannot publish a new approved version. The administrative identity that deploys reviewed catalog files must be separate from an agent's search and connection identity. The first release does not require a web administration UI or an administrative CLI.

The current scope excludes automated assessment of privacy terms, data retention promises, training use, and subprocessors. Manual registration does not resolve that separate trust problem.

## Existing projects reviewed

The conversation reviewed public documentation on December 4, 2026. These are candidates for evaluation, not verified replacements for the proposed system. No project was selected, installed, or tested as the foundation.

### MCPProxy

[MCPProxy](https://github.com/smart-mcp-proxy/mcpproxy-go) provides discovery through `retrieve_tools`, detailed definitions through `describe_tool`, managed connections, and proxied execution. Its [manual trust mode](https://docs.mcpproxy.app/features/security-quarantine/) documents review holds for new servers and changed tool definitions.

The manual setting and restricted agent credentials matter. Administrative MCP clients can approve changes. The project is a gateway rather than the proposed embedded SDK with direct UTCP execution.

### agent-discover

[agent-discover](https://github.com/keshrath/agent-discover) documents runtime provider discovery, installation consent, activation, definition hash pinning, quarantine, and client notifications.

Its public registry search and installation workflow would need evaluation against the requirement for a tightly curated catalog. A complete fit for direct UTCP execution and the reusable SDK was not established.

### MCP Gateway and Registry

[MCP Gateway and Registry](https://github.com/agentic-community/mcp-gateway-registry) provides shared registration, discovery, authentication, access control, and downstream connection management.

Its [release notes](https://github.com/agentic-community/mcp-gateway-registry/releases) describe automatic tool-list refresh. A human approval gate for every resulting change was not verified in the conversation.

### UTCP Agent and SDKs

[UTCP Agent](https://github.com/universal-tool-calling-protocol/utcp-agent) demonstrates selecting and executing tools from configured manuals. The [Python UTCP implementation](https://github.com/universal-tool-calling-protocol/python-utcp) provides protocol building blocks.

The conversation did not establish that they provide the full curated MCP discovery service, manual version governance, and framework-independent runtime required here.

## Verification limits

The project survey records candidates for later evaluation. No project was selected or tested as a foundation. The [build checklist](../tasks.md) owns the planned acceptance checks; [P06](decisions.md#p06-emit-metadata-only-audit-events-to-a-host-callback) records the optional audit proposal. The historical [documentation checks](../.audit/documentation.tsv) cover earlier drafts and do not establish runtime behavior.
