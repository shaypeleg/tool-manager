# Browser tool manager

This surface extends the existing browser app at `/tools`. It is an Operate interface for configuring discovery exposure of synthetic UTCP endpoints and real HTTPS GET/POST tools. The original chat remains at `/`.

## Direction contract

THESIS: Keep registration and endpoint availability distinct. A tool can leave discovery while its endpoint remains in the library.

OWN-WORLD: Inherit the existing pale green canvas, white panels, dark green ink and actions, Helvetica/IBM Plex sans stack, fine green borders, and modest rounded controls. No replacement visual identity.

STORY: Scan registered tools, change discovery with a switch, remove with an inline confirmation, or register through a manual URL, explicit API definition, or fake endpoint. Review arguments, authentication references and visible callers before saving. A manual import reads metadata without invoking its tools.

FIRST VIEWPORT: Existing app header and Chat/Tools navigation; Tools heading and Add tool action; a scope message; registered/library tabs, search, discovery filter, then a three-column registry table. Registration expands inline with source and ID first, authentication, the selected source's fields and preview, then caller checkboxes and Register tool. JSON schemas sit side by side on desktop and stack on phones, as do registry rows.

FORM: A scoped extension of the existing browser surface. No concept roll applies. The signature interaction is removal followed by restoration from the permanent endpoint library; short switch motion only, respecting reduced motion.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Implementation notes

The existing visual system is preserved in `web/public/app.css`; surface-specific rules live in `tools.css`. No new fonts, raster assets, or dependencies ship. Snapshot exports contain registration metadata only. The scope notice distinguishes local discovery updates from a hosted WxO bundle refresh.

Registration offers a Source selector for a UTCP manual URL, direct endpoint details, or an existing fixture. Real tools support HTTPS GET/POST with object input and response JSON schemas. Manual loading previews supported definitions and reports unsupported entries without invoking tools; saving re-fetches and fingerprints the selected definition. Execution checks imported metadata for freshness; a direct tool's saved definition is its reviewed authority. Real endpoint definitions remain in the library after removal. Discovery supplies metadata; the runtime calls UTCP providers directly.

Authentication accepts None, Bearer token, or an API key in a header. The form saves environment variable names, never inline credential values. Optional `.env.tools` values load through `npm run web`, `npm run agent`, `npm start`, and Compose; remote runtimes require their own values. Manual and endpoint URLs share an origin. A public manual may advertise an authenticated tool; a private manual and endpoint must share one credential configuration. A manual's declared authentication takes precedence over the form fallback.

Direct registration collects argument and response JSON schemas and, for POST, an optional JSON body argument. Without that selection, non-path arguments become the JSON body; with it, the selected argument becomes the body and remaining arguments become query parameters. POST is dispatched once without automatic retry. Caller checkboxes constrain discovery visibility. Rows identify Fixture, UTCP manual, or HTTP API sources, show the actual GET/POST method, and distinguish real APIs from synthetic fixtures.

Managed disable/remove blocks cached calls locally with `denied`; an uncached discovery request returns transient `approval_unavailable` through the optional exposure check. Neither case permanently retires the version, allowing one persistent SDK client to disable/enable or remove/restore the same ID and version. Catalog retirement semantics remain unchanged. The WxO bundle places the exported registry at `catalog/tool-manager.json`, so the existing toolkit digest includes exposure changes. Integration coverage verifies both cycles in one client, and a compiled bundle smoke test passed with the exported registry.

Desktop and mobile screenshots are development evidence under `.impeccable/review/`, not shipping assets. Existing visual system files are not rewritten for this extension.

## Finish evidence

This is an ordinary extension of the incumbent interface, with no new world or approved system change. The FINISH contract's documentation requirement is discharged by the comparison below, following Impeccable's ordinary-extension routing; no new `DESIGN.md` or `.impeccable/design.json` is introduced. The concept seed is not applicable to this precisely specified scoped extension.

Compared `web/public/app.css` and `web/public/index.html` with `web/public/tools.css`, `web/public/tools.html`, and `web/public/tools.js`, using `PRODUCT.md` and the supported registration subset in `README.md` for product truth. The Tools page loads the shared stylesheet first and reuses its ink, muted text, panel, border, accent, hover, error, and focus variables, header/navigation, primary and secondary buttons, and visible focus treatment. Surface rules retain the inherited sans stack, fine borders, white panels, and modest radii. Source and authentication selects, environment fields, manual loader/preview, and caller fieldsets extend the native control vocabulary. Schema editors use the existing monospace family, with side-by-side argument/response fields on desktop. Their sizes and state colors are not promoted into global tokens. At 760px and below, registry rows stack, form/schema fields become one column, and the manual loader wraps. The switch's 160ms transition is removed for reduced motion.

Removal confirmation explains that the endpoint remains available. Cancel returns focus to the tool's discovery switch; completed mutations focus the matching surviving control or the active view tab when that control is no longer present. Registration Cancel returns focus to Add tool. Scope and registration messages distinguish local discovery changes from the separate hosted WxO bundle refresh. The scripted chat preview does not consult discovery.

The real-tools finish review returned **ship** for the full scoped UI extension, with all five captures valid and no material fixes. Evidence under `.impeccable/review/real-tools/` comprises `desktop-manual.jpg` (923×2566), `desktop-http.jpg` (923×3100), `desktop-list.jpg` (923×1767), `mobile-http.jpg` (325×4815), and `mobile-list.jpg` (325×2526). Targeted backend reads covered registration, authentication, schemas, and POST behavior; this was not a full backend audit. The implementation handoff reports all 135 tests, typecheck, and build passing, and an empty detector result (`[]`). This documentation pass checked source comparison and ran `git diff --check`. No shipping raster provenance is required because this extension ships no raster assets.

No incumbent design rules were replaced or drift repaired. The inherited system-font fallback for display text remains an incumbent craft-floor exception; it is not canonized as guidance for future surfaces.
