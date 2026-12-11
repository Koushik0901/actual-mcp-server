# deploy/zimaos

Scripts that run the two MCP containers of this fork on a ZimaOS server, from published releases only.
The procedure, the checks and the limits are in
[docs/guides/deployment.md](../../docs/guides/deployment.md#zimaos-release-deploys-this-fork).

| File | Purpose |
|------|---------|
| `deploy-release.sh` | Verify a release, build its image, switch both containers, roll back on failure; `--status`, `--rollback` |
| `release-lib.sh` | Shared checks: release tag form, image labels, the release in force |
| `start-actual-mcp.sh` | The read-only server (`actual-mcp`), tailnet only through Tailscale Serve |
| `start-openbot-mcp.sh` | The server for the OpenBot agent (`actual-mcp-openbot`), an allow-list of writes, write caps and the audit log |
| `mcptest.sh` | Smoke test of a running container: `sh mcptest.sh 3600` |

The scripts are installed from each release into the server folder by `deploy-release.sh`; the first
copy of `deploy-release.sh` and `release-lib.sh` is placed there by hand.
