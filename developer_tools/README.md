# Developer tools

The documentation MCP tools live in `developer_tools/`. They help people and agents answer
questions about OWG with citations to its guides, generated references and source
documentation. ToolLocker supplies authentication and permissions; the existing
`toollocker.docs` imports remain compatible.

The code tools that once lived here (`code__*`: git status, history, diffs, search and a source
index over allowed repositories) were removed on 2026-12-23. They were development tools, used
twice in production, and a coding agent works with git on its own working copy. The control
node's containers carry no git.

## Connect and inspect

Connect an MCP client to the configured control-node listener, normally
`http://CONTROL:8443/mcp`, with its own OWG account key. Use a trusted LAN/VPN or HTTPS proxy.
The account needs the relevant tool patterns and sensitivity level; model-driven calls also
need `use-tools`. For console checks, open **Settings → Tools → Try a tool → Connect**.
[ToolLocker setup](/docs/modules/toollocker) covers installation and access control.

| Tools | Purpose |
| --- | --- |
| `docs__search`, `docs__read`, `docs__list_topics` | Search and read caller-visible guides with canonical citation URLs. |
| `docs__find_endpoint`, `docs__lookup_setting`, `docs__explain_ability` | Generated API, shipped-default and permission references. |
| `docs__code_outline`, `docs__code_symbol` | Read allowlisted source documentation; administrator access required. |

[Docs Ask](/docs/web-app/help) uses the existing Responses tool loop and canonical help prompt
with the `docs__*` tools. It still needs a configured `docs-help` role and an available model.

## External developer integrations

Superusers can add these official HTTP servers through **Tools → Remote MCP servers**.
Use the existing remote editor and review the discovered tools and group access. Public mode
is only for intentionally unauthenticated HTTPS servers. See
[remote server configuration](/docs/modules/toollocker#add-other-mcp-servers) for credentials,
removal and fixed stdio commands.

| Server | MCP URL | Use and authentication |
| --- | --- | --- |
| [Context7](https://github.com/upstash/context7) | `https://mcp.context7.com/mcp` | Version-specific library docs through `resolve-library-id` and `query-docs`; optional bearer key raises service limits. |
| [Microsoft Learn](https://learn.microsoft.com/en-us/training/support/mcp) | `https://learn.microsoft.com/api/mcp` | Public Microsoft documentation and code samples; public HTTPS mode, no key. |
| [GitHub](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md) | `https://api.githubcopilot.com/mcp/x/all/readonly` | Read-only repository/issue tools using a suitable GitHub bearer token. |

These are upstream services, not bundled dependencies. Availability, quotas and permissions
belong to their operators. The OWG remote editor supports bearer credentials; it does not run
an interactive OAuth login or configure arbitrary request headers. Use compatible URL options
(such as GitHub's read-only endpoint) or an operator-managed stdio server when necessary.

## Extend and verify

| File | Responsibility |
| --- | --- |
| `developer_tools/docs.py` | Signed caller-bound docs adapter; visibility remains enforced by WeightRoom. |
| `toollocker/docs.py` | Compatibility entry point; keeps existing installations working. |
| `tests/test_docs_tools.py` | MCP protocol and caller permissions. |

Never accept shell commands, arbitrary database SQL or unrestricted file paths in a tool.
[Tool authoring](/docs/modules/toollocker#add-a-python-tool) covers independent custom tools and
deployment.

Run from the repository root:

```bash
.venv/bin/pytest tests/test_toollocker.py tests/test_docs_tools.py
.venv/bin/python scripts/docs-coverage.py
```

The documentation maintenance checks in `docs/agents.md` cover the guide catalogue and source
references. Generated source documentation and MCP schemas come from the implementation;
update this guide when behavior or operator setup changes.
