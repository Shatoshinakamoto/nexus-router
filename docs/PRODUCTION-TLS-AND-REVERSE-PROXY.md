# Production TLS & Reverse Proxy Guide (`NXR-32`)

`nexusHttpProxy.js` binds to `127.0.0.1:20128` by default and **refuses non-loopback binds without an explicit `apiKey`** (`CWE-306`). In production, terminate TLS at a reverse proxy or tunnel in front of the loopback listener.

## 1. Caddy (Automatic HTTPS)

```caddyfile
router.example.com {
    reverse_proxy 127.0.0.1:20128 {
        flush_interval -1
    }
}
```

## 2. NGINX (SSE Streaming Safe)

```nginx
server {
    listen 443 ssl http2;
    server_name router.example.com;

    ssl_certificate     /etc/letsencrypt/live/router.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/router.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:20128;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 300s;
    }
}
```

## 3. Cloudflare Tunnel (`cloudflared`)

```yaml
tunnel: <TUNNEL_UUID>
credentials-file: /etc/cloudflared/<TUNNEL_UUID>.json

ingress:
  - hostname: router.example.com
    service: http://127.0.0.1:20128
  - service: http_status:404
```

## Security Checklist

- Keep `HOST=127.0.0.1` whenever a reverse proxy or tunnel runs on the same host.
- Always set a strong `apiKey` (`Bearer` token) when exposing the proxy beyond localhost; `createNexusHttpProxy` enforces `CWE-306` refusal otherwise.
- Gate `/v1/nexus/metrics` behind the same `Authorization: Bearer <apiKey>` header or restrict it at the reverse proxy.
