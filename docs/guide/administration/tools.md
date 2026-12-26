<!--docs
title = "Tools administration"
summary = "Inspect tool servers, access levels, sets and real connection checks."
order = 60
covers = ["/tools"]
-->
# Tools administration

Inspect tool servers, access levels, sets and real connection checks.

## Do it

1. Open **Settings → Tools** and review **Tool service**, **Servers** and their reported configuration time.
2. Use **Tool levels** and **Tool sets** to narrow access. Save the intended section.
3. Under **Try a tool**, select a set/tool, inspect its schema, supply arguments and run it. Results use the signed-in caller.

**Find a setting** and **Changed only** filter the tool settings, the remote servers and the web search key, and stay
in the address. What is typed in **Tool levels**, **Tool sets** or a remote server stays on the page until it is
saved, marked **Unsaved changes.**; each save says beside its button whether it was taken. A tool set without tools is
refused before anything is sent.

Typed fields show and check the schema's numeric range, text length and pattern before a call, so an out-of-range value is named without a round trip. The tool server still validates every argument; other schema rules, and anything sent as raw JSON, are checked only there. The same fields are used in Tool chat.

## Options

A superuser can manage remote MCP servers through the shared remote-server editor. Machine-file servers remain authoritative for their names. [ToolLocker setup](/docs/modules/toollocker) is the installation and authoring home; [Documentation tools](/docs/api/docs-tools) covers `docs__*`.

## Limits and troubleshooting

A tool set only narrows what an account can already see. Sensitivity, tool patterns and model tool permission remain separate checks. Arguments and results can contain private data; inspect the target tool before calling it. An unavailable server is distinct from an empty permitted catalogue.

[Shared form controls and confirmations](/docs/getting-started/navigation#forms-and-confirmations)

The MCP catalogue marks remote tools and tools that declare outside access as `annotations.network: internet`. Locally run tools without an outside-access mark appear as `local`.


## App-provided tools

Add a remote MCP server with its HTTPS endpoint, registered OWG app client ID, saved bearer key, and tool set name. The app must be enabled and allow the caller's group. ToolLocker signs the caller into each tool call through the issuer. The remote app validates that assertion and applies its own account permissions. The saved key still authenticates the ToolLocker connection.

## Web research

Choose **SearXNG** in **Web research** and enter the instance base address with JSON search enabled, or choose **Hosted** and save a Brave Search API key in **Web search credentials**. A superuser can change or remove the saved key. Choose **Off** to disable the built-in set.

Grant `web-research` to the groups that should use the set. Existing tool patterns and sensitivity still apply. In **Try a tool**, connect to the `web` set to call `web_search` and `web_fetch`. The Event log records the caller, trace and outcome. The two tools send queries and fetch requests outside OWG.

[SearXNG search API](https://docs.searxng.org/dev/search_api.html) · [Brave Search API](https://api-dashboard.search.brave.com/api-reference/web/search/get)
