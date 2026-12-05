# Prototype design

The first implementation follows the requirements in [E01 through E04](decisions.md#engineering-decisions-after-review). Its interfaces remain provisional until the live model runs in the [milestone checklist](../tasks.md#first-end-to-end-milestone) provide selection evidence.

## Task lifetime owns selection

A task callback owns its selected capabilities. The runtime ends the task when the callback returns or throws. A retained capability must reject calls after that point.

Connections can outlive a task. Their cache identity includes the caller, exact tool version, and trusted policy and credential context. Reusing a connection requires a new selection in the new task. A cached connection does not authorize a resource request.

The visible candidate catalog is cached under the same caller and security context. Search ranks the complete cached catalog locally; concurrent cold searches share one MCP request. Known connections reuse fresh preparation metadata without another MCP request. Catalog notifications and discovery reconnects invalidate those caches, and cache hits never renew the five-minute approval deadline. Local registration exposure and caller policy are checked even while remote approval remains fresh.

This structure applies Model the Domain. Task lifetime and connection lifetime are different records rather than synchronized flags spread across adapters.

Type System Discipline separates MCP and UTCP configuration into distinct target variants. Boundary Discipline puts catalog parsing and schema validation at the inputs to trusted runtime code.

Separate Before Serializing Shared State gives tasks independent selections. Provider setup has one shared invariant, the credential and provider must describe the same connection. A gate serializes that setup and publishes the pair together. Provider calls remain concurrent.

## Dispatch owns the admission checks

The runtime validates arguments against the reviewed schema and asks host policy about those same arguments. It resolves only the credential type required by the reviewed entry.

Catalog approval and provider comparison have independent five-minute deadlines. Fresh approval does not renew a provider comparison. A provider notification invalidates its comparison before the next call. Generation checks prevent an older asynchronous response from clearing a newer invalidation.

After awaited checks, the runtime checks task lifetime, restrictions, generations, and deadlines again before starting the provider request. An already-started request may finish after the runtime learns a retirement.

A definition mismatch stays blocked for that reviewed connection. A temporary metadata failure prevents dispatch but can recover after successful verification. The runtime never silently changes an existing connection's version.

## One network policy covers both protocols

Discovery and MCP provider sessions use the MCP SDK's Streamable HTTP transport. UTCP uses a reviewed HTTPS GET template and a live manual. A shared network implementation restricts destinations, rejects redirects, and applies time and response limits.

Credentials come from trusted host code. Neither model arguments nor provider metadata can change their destination. Provider errors become fixed safe failures. Known credential values must not reach model-visible results.

Local tests use TLS certificates from a temporary test authority. They must keep certificate verification enabled.

## Design comparison

Two independent sketches considered public begin/end methods with string handles and a task callback with private selected capabilities. An independent reviewer preferred the callback because callers do not coordinate cleanup or transfer handles.

Exhaust the Design Space drove the two sketches before implementation. Laziness Protocol kept one network policy for both protocols. Foundational Thinking and Sequence Work into Verifiable Units put the domain contract and a verified TLS flow before the framework integration.

The callback design is the base. It incorporates the other sketch's shared network policy, explicit discovery-principal binding, TLS fixture verification, response limits, and credential-echo tests.

The review used separate contexts with the inherited model. It did not provide cross-model diversity. A dispatch queue is unnecessary unless implementation demonstrates a shared invariant that generation checks cannot protect.

## Evidence boundaries

The actual AI SDK with scripted model replies can prove dynamic-tool execution and the definitions sent in each request. Real TLS fixtures can prove protocol handshakes, provider destinations, results, and denied-call counts.

Build the Lever produced rerunnable tests, a demo, and an evaluator. Test Behavior, Not Implementation drove literal fixture results and raw provider-arrival counts. Prove It Works required executing those commands and reproducing review findings through actual TLS requests.

Those tests cannot measure language-model selection accuracy or token efficiency. The live evaluator must record paraphrase attempts, exact selected versions, observed provider requests, turns, token usage, and time to the first correct result. A failed attempt remains a failure.

The prototype requires explicit versions. Default-version selection, production authentication, durable catalog publication, and the public SDK contract remain open.
