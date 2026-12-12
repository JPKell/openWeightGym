<!--docs
title = "App integration overview"
summary = "Connect an app to single sign-on, stored Responses, retained media jobs and MCP tools."
order = 28
covers = []
-->
# App integration overview

Use the [app-builder API brief](/docs/api/app-builder) as the request and response contract. Give the brief and this overview to the app developer together.

## Connect to the control node

| App environment variable | Value |
|---|---|
| `OWG_BASE_URL` | The control node model API listener (typically port 8442), or its HTTPS reverse proxy. Model requests, stored Responses, assets and jobs use this base. |
| `OWG_ISSUER` | The issuer's public HTTPS address. Discover OIDC settings and JWKS here. The browser and app backend both need to reach it. |
| `OWG_CLIENT_ID` | Client ID from the app registration in **Users → Single sign-on**. |
| `OWG_CLIENT_SECRET` | Confidential client's secret. Keep it on the app backend. A public PKCE client omits it. |

The console (WeightRoom) hosts the browser experience and exposes the configured issuer. Turnstile on the control node authenticates model API requests, routes inference to LoadCoach and owns the canonical app records. ToolLocker handles MCP on the control node's tool listener (typically port 8443). In Responses, address the set as `/mcp/SET`.

From Docker, use an address for the control host that the container can reach, or the reverse proxy. On Linux, use the host's LAN address or explicitly map `host.docker.internal` to `host-gateway` when the listener is bound to that interface. `localhost` inside the container points to the container. Keep workers behind the control node. Apps need no compute-node ports.

## Capability availability

| Capability | Support |
|---|---|
| OIDC sign-in and linking an existing site | Authorization code with PKCE, exact callbacks, stable `sub` and optional offline refresh grants. |
| Text and tool work | Chat Completions and Responses. Responses can retain chains, run tools and continue stored jobs after disconnect. |
| Retained media | Private assets and background image, video and audio jobs. Progress and effective settings depend on the installed engine and retained outputs. |
| Discovery | Account-filtered model/role availability, media profile bounds and a generated OpenAPI route and request-field inventory. Response shapes and cross-field rules are in the API brief. |
| Research and app MCP | Available when configured and allowed. Hosted models and web tools may contact outside services. |
| App-owned business data and client UI | Managed by the app. OWG keeps the canonical inference and media records listed above. |

Compatibility is best effort. Check the dated [Changes](/docs/api/app-builder#app-changes) in the API brief before updating. The app owner updates each app when its contract changes.

## Worked example 1. Sign-in only

1. Register the site's exact HTTPS callback and the user groups that may sign in. Keep model access off for this app.
2. Configure the OIDC library from `OWG_ISSUER/.well-known/openid-configuration`. Ask for `openid` and any profile claims the site needs. Use S256 PKCE and validate state and nonce. The callback exchanges the code with the verifier and, for a confidential app, the client secret.
3. Validate the ID token's signature, issuer, audience and expiry. Store the stable `sub` with the site's user row and start the site's own session. For a migration, use the [existing-site guide](/docs/api/link-existing-site).
4. Sign in as an allowed user and confirm the same site account opens on repeat sign-in. If the app requests `owg-models`, confirm the issuer refuses that scope for this registration.

## Worked example 2. A Chat turn in the app and console

Register an app that can use models and request `openid owg-models`. Use the signed-in person's access token on the model API. Set `MODEL` to an available chat model from `GET /v1/models`. The example requires `curl` and `jq`.

```bash
response_id=$(
  jq -n --arg model "$MODEL" '{
    model: $model, input: "What is a prime number?", store: true,
    project: "chat-demo", conversation: "example-1"
  }' |
  curl -fsS "$OWG_BASE_URL/v1/responses" -H "Authorization: Bearer $ACCESS_TOKEN" \
  \
  -H 'Content-Type: application/json' -d @- |
  jq -er .id
)
curl -fsS "$OWG_BASE_URL/v1/responses/$response_id" \
  -H "Authorization: Bearer $ACCESS_TOKEN" | jq '{id, status, output, owg}'
```

Sign in to the console as the same person. Open **Logs → Responses** and select the recorded response. Confirm its ID and conversation match the app's API result. Save the returned response ID in the app's conversation and pass it as `previous_response_id` for the next turn.

## Worked example 3. Recover a background image job

Use the person's model access token. Choose an image model returned by `GET /v1/models`, then set `WIDTH` and `HEIGHT` from its advertised bounds.

```bash
job_id=$(
  jq -n --arg model "$IMAGE_MODEL" --argjson width "$WIDTH" --argjson height "$HEIGHT" '{
    model: $model, prompt: "A blue mug in window light", width: $width, height: $height,
    project: "image-demo", background: true
  }' |
  curl -fsS "$OWG_BASE_URL/v1/images/generations" -H "Authorization: Bearer $ACCESS_TOKEN" \
  \
  -H 'Content-Type: application/json' -d @- |
  jq -er .id
)
```

Save `job_id` in the app's URL or database and reload. Poll the ID with the same person's current access token. While it is queued or running, keep polling or use the events endpoint. After completion, use the returned output asset ID.

```bash
job=$(curl -fsS "$OWG_BASE_URL/owg/jobs/$job_id" -H "Authorization: Bearer $ACCESS_TOKEN")
jq '{status, progress, error}' <<<"$job"
asset_id=$(jq -er '.outputs[0].asset_id' <<<"$job")
curl -fsS "$OWG_BASE_URL/owg/assets/$asset_id/content" \
  -H "Authorization: Bearer $ACCESS_TOKEN" -o recovered.png
```

Confirm the image reopens in the app after reload. If the job is terminal without an output, show the record's error instead of requesting an asset.

## Verify delegated MCP callers

The app's MCP service authenticates the saved static bearer key first. For `tools/call`, also verify the `X-OWG-On-Behalf-Of` JWT. Obtain and cache the JWKS from the configured issuer's discovery document. Refresh on an unknown key ID. Pass the configured issuer and this receiving app's client ID into the verifier below. Reject on validation failure, then apply the app's tool and data permissions for the returned `sub`.

<!-- mcp-assertion-verifier -->
```python
import base64
import json
import re
import time

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa


def verify_caller(token, jwks, issuer, audience, now=None):
    """Verify ToolLocker's short-lived delegated caller and return its signed claims."""
    def decode(part):
        if not re.fullmatch(r"[A-Za-z0-9_-]+", part):
            raise ValueError("Invalid token encoding")
        return base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))

    if not isinstance(token, str) or len(token) > 4096:
        raise ValueError("Invalid caller assertion")
    try:
        head, body, signature = token.split(".")
        header = json.loads(decode(head))
        if header.get("alg") != "RS256" or header.get("typ") != "JWT":
            raise ValueError("Unexpected token header")
        key = next(row for row in jwks["keys"] if row.get("kid") == header["kid"]
                   and row.get("alg") == "RS256" and row.get("kty") == "RSA"
                   and row.get("use") == "sig")
        public = rsa.RSAPublicNumbers(int.from_bytes(decode(key["e"]), "big"),
                                     int.from_bytes(decode(key["n"]), "big")).public_key()
        public.verify(decode(signature), f"{head}.{body}".encode(), padding.PKCS1v15(), hashes.SHA256())
        claims = json.loads(decode(body))
        now = int(time.time()) if now is None else now
        issued, expires = claims["iat"], claims["exp"]
        if (claims.get("iss") != issuer or claims.get("aud") != audience
                or claims.get("purpose") != "mcp-on-behalf-of" or claims["act"]["sub"] != "toollocker"
                or not isinstance(claims["sub"], str) or not claims["sub"]
                or type(issued) is not int or type(expires) is not int
                or expires - issued != 60 or not issued <= now < expires
                or not re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", claims["trace"])):
            raise ValueError("Unexpected caller claims")
        return claims
    except (AttributeError, InvalidSignature, KeyError, StopIteration, TypeError, ValueError):
        raise ValueError("Invalid caller assertion") from None
```
