# S-04: WebSocket Shim for pi RPC – Spike Findings

**Date:** 2026-06-04  
**Status:** ✅ Complete  
**Sandbox ID:** `8767b5f3-6490-4e6e-a965-0c823e5a9800` (deleted at end)  
**Region:** centralus  

---

## Summary

A minimal Node.js WebSocket shim was built, deployed into an ACA sandbox, and validated end-to-end from the host machine. The shim bridges WebSocket clients to `pi --mode rpc` stdin/stdout. The full round-trip (WS connect → prompt → streaming events → `agent_end`) was confirmed working with a live LLM call to Azure AI Foundry.

**Shim file:** `spikes/shim/shim.js`

---

## Step 1 – Shim Design

### Architecture

```
Host WS Client
      │  WSS (TLS via adcproxy.io)
      ▼
[ACA Sandbox: 0.0.0.0:8765]
  shim.js (Node.js)
      │  stdin/stdout (JSONL per pi RPC spec)
      ▼
  pi --mode rpc --no-session
      │  HTTPS
      ▼
  Azure AI Foundry
```

### Key implementation decisions

| Decision | Choice | Rationale |
|---|---|---|
| WS library | `ws` npm package | Minimal, no framework overhead |
| JSONL framing | Custom `attachJsonlReader` using `StringDecoder` | `readline` splits on U+2028/U+2029 — not compliant per pi RPC spec |
| Auth | `?secret=<SHIM_SECRET>` query param on WS upgrade | Simple shared-secret; no token refresh needed; checked before `wss.handleUpgrade` |
| pi stderr | Logged locally, NOT forwarded to WS client | Keeps the WS channel clean (protocol-only); avoids leaking pi internal logs |
| Process lifecycle | One pi process per WS connection | Simplest; each client gets isolated session state |
| Cleanup on disconnect | `pi.stdin.end()` + 3s SIGTERM fallback | Graceful shutdown; allows pi to flush session if needed |

### Shim config (env vars)

| Env var | Default | Purpose |
|---|---|---|
| `SHIM_PORT` | `8765` | Listening port |
| `SHIM_SECRET` | `""` (auth disabled) | Shared secret for WS auth |
| `PI_BIN` | `pi` | Path to pi binary |
| `PI_EXTRA_ARGS` | `""` | Extra args passed to pi |

---

## Step 2 – Sandbox Setup

```bash
aca sandbox create \
  --disk ubuntu \
  --label name=s04-ws-shim \
  --label spike=s04
# → Sandbox ID: 8767b5f3-6490-4e6e-a965-0c823e5a9800
# → State: Running (reached immediately)
```

### Node.js installation

Node.js is **NOT** pre-installed on the `ubuntu` disk image (unlike Git). Must install explicitly:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs
# → Node.js v22.22.3, npm 10.9.8 (~30s total)
```

### pi installation

```bash
npm install -g @earendil-works/pi-coding-agent
# → pi 0.78.1 installed to /usr/bin/pi
```

**Finding:** pi installs cleanly on the sandbox Ubuntu image via npm global install. No special dependencies needed.

### ws npm package

```bash
mkdir -p /opt/shim && cd /opt/shim
npm init -y && npm install ws
# → 1 package added in ~500ms
```

---

## Step 3 – Copying shim into sandbox

```bash
aca sandbox fs write \
  --id <sandbox-id> \
  --path /opt/shim/shim.js \
  --file spikes/shim/shim.js
# → Uploads instantly
```

**Finding:** `aca sandbox fs write` works perfectly for single-file uploads.

---

## Step 4 – Running the shim

```bash
aca sandbox exec --id <sandbox-id> -c "
  cd /opt/shim
  export SHIM_SECRET=spike04secret
  nohup node shim.js >> /tmp/shim.log 2>&1 &
  echo $! > /tmp/shim.pid
"
```

Shim log confirms startup:
```
[shim] Listening on ws://0.0.0.0:8765
[shim] Auth: ?secret=<SHIM_SECRET> required
```

**Finding:** `nohup … &` inside `aca sandbox exec` correctly backgrounds the process. The shim survives after the `exec` command exits.

**Gotcha:** Port 8765 must not already be in use. If `exec` is re-run, the old process must be killed first (`kill <pid>`).

---

## Step 5 – Port Exposure

```bash
aca sandbox port add \
  --id <sandbox-id> \
  --port 8765 \
  --anonymous
```

Output:
```json
{
  "port": 8765,
  "auth": { "anonymous": true },
  "url": "https://8767b5f3-6490-4e6e-a965-0c823e5a9800--8765.centralus.adcproxy.io",
  "protocol": "Http",
  "activationMode": "Manual"
}
```

**URL pattern:** `https://<sandbox-id>--<port>.<region>.adcproxy.io`  
**WebSocket URL:** `wss://<sandbox-id>--<port>.<region>.adcproxy.io` (TLS upgrade works automatically)

### Port exposure latency (measured)

| Operation | Latency |
|---|---|
| `port add` (initial) | ~1s |
| `port remove` | ~1s |
| `port add` (re-expose) | ~1s |
| `port list` | <1s |

Port exposure is near-instant (~1s). No warm-up time observed.

---

## Step 6 & 7 – End-to-End Test from Host

### Provider auth challenge

The sandbox has no Azure credentials by default. `DefaultAzureCredential` in the `@nquandt/pi-azure-foundry` extension hangs waiting for managed identity.

**Workaround used for spike:** Obtain an Azure AI token on the host and inject it as `api-key` in the config:

```bash
AZ_TOKEN=$(az account get-access-token \
  --resource https://ai.azure.com \
  --query accessToken -o tsv)

# Write config with token as api-key value
cat > azure-foundry-token.config.json << EOF
{
  "resourceId": "nicho-mghacx72-eastus2",
  "projectId": "nicho-mghacx72-eastus2",
  "auth": { "type": "api-key", "apiKey": "$AZ_TOKEN" }
}
EOF

aca sandbox fs write \
  --id <id> \
  --path /root/.pi/azure-foundry.config.json \
  --file azure-foundry-token.config.json
```

**Production recommendation:** Use sandbox managed identity (assign the sandbox a user-managed identity with Azure AI Foundry role) so no token injection is needed.

### Test client (Node.js, run on host)

```javascript
const ws = new WebSocket(
  "wss://8767b5f3-6490-4e6e-a965-0c823e5a9800--8765.centralus.adcproxy.io?secret=spike04secret"
);
ws.on("open", () => {
  ws.send(JSON.stringify({
    type: "prompt",
    message: "Reply with exactly three words: WEBSOCKET SHIM WORKS"
  }));
});
ws.on("message", (data) => { /* process pi RPC events */ });
```

### Results

```
Connection time:      969ms
Time to first event:  1246ms after send (response event: prompt accepted)
Time to first text:   3462ms after send (first LLM text_delta)
Total round-trip:     4637ms (connect → agent_end)
Events received:      12
agent_end received:   true
Response text:        "WEBSOCKET SHIM WORKS"
```

**Events stream received:**
```
response        ← prompt accepted
agent_start
turn_start
message_start   ← first message (likely tool/thinking)
message_end
message_start   ← assistant text message
[text_delta × N]
message_end
turn_end
agent_end
```

---

## Step 8 – Latency Summary

| Metric | Value | Notes |
|---|---|---|
| Port exposure (`port add`) | ~1s | API call to adcproxy.io |
| WS connection (host → sandbox) | ~969ms | TLS + adcproxy.io routing |
| Time to first pi event | ~1246ms | Pi startup + prompt dispatch |
| Time to first LLM text | ~3462ms | Includes Azure AI Foundry cold path |
| Total round-trip | ~4637ms | WS connect → agent_end |
| Pi startup overhead | ~277ms | From prompt send to first event |

---

## Step 9 – Cleanup

```bash
echo "y" | aca sandbox delete --id 8767b5f3-6490-4e6e-a965-0c823e5a9800
# → Deleted sandbox: 8767b5f3-6490-4e6e-a965-0c823e5a9800
```

---

## Auth Validation

Wrong-secret connections are rejected at the shim's HTTP upgrade handler:

```
ws.on("error") → "Unexpected server response: 502"
```

The `502` is returned by adcproxy.io (the reverse proxy) after the shim sends `HTTP/1.1 401 Unauthorized` and destroys the socket. The connection is effectively rejected; no pi process is spawned.

---

## Findings & Recommendations

### ✅ What works

1. **WS shim mechanics**: Full bi-directional bridge between WebSocket and pi RPC stdin/stdout works correctly.
2. **JSONL framing**: Custom reader (not `readline`) correctly handles pi's strict framing spec.
3. **Port exposure**: `aca sandbox port add --anonymous` exposes a port in ~1s with a stable public HTTPS/WSS URL.
4. **Auth**: Shared-secret query-param auth correctly blocks unauthenticated connections.
5. **Per-connection pi process**: Each WS client gets its own isolated pi instance.
6. **Streaming**: All pi RPC events (`agent_start`, `turn_start`, `message_update` text deltas, `agent_end`, etc.) stream to the WS client in real-time.
7. **Cleanup**: WS disconnect gracefully terminates pi via `stdin.end()` + SIGTERM fallback.

### ⚠️ Issues Found

| Issue | Severity | Fix |
|---|---|---|
| Node.js not pre-installed in ubuntu image | Medium | Add Node.js install to sandbox setup automation |
| No provider auth in sandbox by default | High | Use managed identity or bake provider config into sandbox image |
| Azure AI token expires (1h default) | High | Use `DefaultAzureCredential` via managed identity in production |
| adcproxy.io returns 502 (not 401) for rejected upgrades | Low | Cosmetic; rejection still works |

### Production Architecture Recommendations

1. **Provider auth**: Assign a user-assigned managed identity to the sandbox group with `Azure AI Developer` role on the Foundry project. The `DefaultAzureCredential` in the extension will pick it up automatically via IMDS.

2. **Secret management**: Replace the `?secret=` query param with an Azure-issued short-lived token (e.g., from ACA sandbox's built-in auth or Azure AD). For internal use, the query-param approach is acceptable.

3. **One-pi-per-connection vs shared**: Current design spawns one pi per connection (isolated sessions). For an orchestration use case where multiple connections share a session, a different multiplexing design is needed.

4. **Sandbox image**: Build a custom disk image (via `aca sandbox commit`) with Node.js + pi + `ws` pre-installed to eliminate the ~2min setup time.

5. **Port activation mode**: The exposed port shows `"activationMode": "Manual"` — investigate `Auto` activation mode if sandbox auto-resume on port access is needed.

---

## Files Produced

| File | Description |
|---|---|
| `spikes/shim/shim.js` | WebSocket shim (production-ready for spike purposes) |
| `spikes/s04-websocket-shim.md` | This document |
