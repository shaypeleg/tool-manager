# Tool Server Manager

Tool Server Manager lets an agent discover approved tools through an MCP discovery service and call selected providers using UTCP or MCP. The local prototype includes authenticated synthetic billing endpoints and a browser chat.

The browser tool manager at `/tools` controls discovery registrations for fake endpoints and real HTTPS APIs. Users can enable, disable, add, remove, and restore registrations. Removing a registration leaves its endpoint definition in the permanent library and never stops its provider. Users can select a fake endpoint, import a UTCP manual URL, or enter a GET/POST endpoint, argument and response JSON schemas, authentication and caller visibility. Imported definitions are reviewed before registration and checked against their manual during execution. Direct definitions use the saved registration as their reviewed contract.

Real tools support unauthenticated access, bearer tokens and API keys in headers. Credentials are environment references, with values supplied to the runtime outside the catalog and agent context. JSON POST requests are dispatched once, without automatic replay after failure. Unsupported manual templates are reported explicitly. Only selected configured callers can discover a real registration.

Changes persist locally and affect local discovery on subsequent requests. A separately hosted WxO agent requires its MCP bundle to be refreshed. The browser distinguishes these scopes. The scripted chat preview does not consult discovery.

Preserve caller visibility, resource authorization, the existing chat, and separately managed MCP tool registrations. All fixture data is synthetic. The payment endpoint simulates a result and makes no real payment.

The browser manager extends the established restrained green interface and native HTML controls. It adds no visual identity, dependencies, or shipping raster assets. Detailed usage is in README.md; the UI contract is in docs/tool-manager-ui.md.
