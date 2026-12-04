# Architecture and flows

One discovery service owns the team's reviewed catalog. Each host embeds the SDK and supplies authenticated caller context, task boundaries, application policy, and provider credentials. The model selects a capability and proposes arguments. The SDK performs the network operations.

## Discovery and execution

The diagram shows the flow the prototype will test. The model selects a tool, the SDK prepares it, and the framework exposes the ready tool for this task. The [milestone decision](decisions.md#e04-first-milestone-defaults) records which parts depend on prototype evidence.

```mermaid
sequenceDiagram
    participant M as Model and framework
    participant R as SDK in trusted host
    participant D as Discovery service
    participant H as Host policy
    participant P as Remote provider
    M->>R: Search for a capability
    R->>D: Search with authenticated caller context
    D-->>R: Catalog-visible candidates
    R->>H: Filter candidates for caller and task
    R-->>M: Permitted shortlist
    M->>R: Select tool
    R->>D: Prepare approved exact version for caller
    D-->>R: Reviewed definition and destination
    Note over R,P: Resolve host credential and verify advertised definition before ready
    R-->>M: Selected tool ready for this task
    M->>R: Request action with arguments
    R->>H: Authorize caller, task, tool, version and validated arguments
    alt Allowed and all checks current at dispatch
        R->>P: Direct UTCP request or MCP tool call
        P-->>R: Result or provider error
        R-->>M: Result or safe failure
    else Denied or unverifiable
        R-->>M: Failure
    end
```

Discovery authenticates and filters direct requests by ID as well as searches. A host can further restrict what the model sees. A host callback runs inside that host. A remote discovery client must satisfy the service's own visibility rules. Returning approved connection information gives the SDK enough to prepare access. It does not establish a provider connection on the host or authorize a particular invoice lookup.

Bind cached connections to the caller, exact version, and relevant credential and policy context. Track selection separately for each task. End of task removes callable access, including calls through remembered handles. Later tasks can reuse a cached connection only after selection and checks. The provider receives only its intended credential. See [E01](decisions.md#e01-authorize-visibility-and-execution-at-their-respective-boundaries).

## Publication and refresh

An administrator deploys a complete reviewed file bundle. Publication makes a new tool searchable. Existing handles keep their selected version while permitted and available. Recreating a handle is a new selection. The [pilot plan](../planning.md#before-a-team-pilot) covers validation, durable restrictions, and rollback.

The SDK checks catalog approval at discovery reconnect and before a call would use an approval aged five minutes or more. Credential refresh and provider activity do not renew approval. A known denial or retirement blocks new dispatch immediately. An already-dispatched call may finish.

A provider can change while the catalog stays still. The SDK compares advertised metadata on setup, provider reconnect, a provider tool-list change, and bounded revalidation of a cached tool. An unanswered required check blocks use. A detected difference blocks that tool pending reviewed publication. An unchanged tool can resume once its own checks pass. This uses provider signals where available and needs no custom catalog subscription. See [E02](decisions.md#e02-recheck-catalog-approval-and-advertised-definitions-separately).
