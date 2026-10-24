# GridStamp on Railway

Project: `mnemopay-gateway` (`dacdbca2-2951-4b4a-8fad-a75e1b82587d`).
Service: `gridstamp` (`7873b778-a06a-4bd2-ad41-6749ec182271`).
Environment: `production`.

Serverless auto-sleep is enabled (`deploy.sleepApplication = true`). Railway
sleeps the service when idle and wakes it on incoming traffic. The first
request may take longer while it wakes. Avoid periodic uptime probes that
keep the service active. The persistent volume remains attached while asleep.

The Docker build compiles TypeScript from source. Do not rely on uploading
the gitignored `dist/` directory. HTTP serves port 3201 and `/health` is the
deployment health check.

Required service variables:

| Variable | Value |
| --- | --- |
| PORT | 3201 |
| REQUIRE_AUTH | true |
| GRIDSTAMP_PERSIST_DIR | /data |
| GRIDSTAMP_ROBOT_ID | gridstamp-production |
| PORTAL_URL | https://getbizsuite.com |
| GRIDSTAMP_HMAC_SECRET | Stable secret stored only in Railway |

Mount the `gridstamp-volume` persistent volume at `/data`. Keep one replica:
the current persistence implementation uses local JSON files. Preserve the
signing secret across deployments so existing signatures remain verifiable.

The API requires a BizSuite API key via `x-api-key`. Health and the MCP server
card are public. MCP clients connect to `https://gridstamp.mnemopay.com/mcp`.

The Railway custom domain requires `gridstamp` CNAME
`zyh57pmw.up.railway.app`. Remove conflicting A/AAAA records when cutting over.
Preserve unrelated DNS entries, including mail and MCP ownership proofs.

Migration validation on 2026-10-23: production TypeScript build and all 262
non-stress tests passed. A local Streamable HTTP MCP client initialized,
listed 12 tools, and created a signed location stamp. Historical Fly data
has not been recovered or imported into the new volume.

The dependency refresh leaves a high-severity advisory in the existing
sharp 0.33 dependency; its fix requires a separate sharp version upgrade.

The Railway deployment is healthy. Its public service domain returned health
200, a version 1.4.0 server card with 12 tools and required authentication,
401 for a missing key, and 403 for an invalid key. Namecheap now contains the
Railway CNAME and ownership TXT; unrelated records were read back unchanged.
DNS caches and Railway certificate issuance may delay the custom-domain cutover.

An authenticated local MCP test also created a stamp, restarted the process
using the same directory and signing secret, and verified the persisted stamp
with `valid: true` and `tampered: false`. The portal key checker was a local
test fixture; this does not certify a real customer's production API key.

At final verification, Google and Cloudflare DNS both returned the expected
ownership TXT and Railway CNAME. Railway still reported
`CERTIFICATE_STATUS_TYPE_VALIDATING_OWNERSHIP`, so custom-domain HTTPS was not
yet working. The verified temporary endpoint is
`https://gridstamp-production.up.railway.app/mcp`.

Follow-up: Railway issued valid certificates and verified ownership.
`https://gridstamp.mnemopay.com/health` returned HTTP 200 with normal TLS
verification on 2026-10-23. Serverless sleep-on-idle is enabled and persisted
in railway.toml; the service must be redeployed to apply it to a container.
