# Behind a reverse proxy

Thingport works on its own address, `http://<host>:<WEB_PORT>`. To give it a domain name or HTTPS, put a reverse proxy
in front of it, such as Nginx Proxy Manager, Caddy, Traefik or nginx. Point the proxy at the port Thingport listens on
(`WEB_PORT`: 80 by default, 8580 in the Unraid, TrueNAS and CasaOS installs). Thingport runs nginx already and passes
`/api` on to its backend, so the proxy needs one host and no path rules of its own. A proxy in the same Docker network
can use the service name instead: `http://thingport:8080` (`http://frontend:80` on the two-container setup). HTTPS is up
to you: Thingport works over plain HTTP too.

The proxy has to let through what Thingport sends. When it turns a request down, the Thingport web app and the
Thingport Grab extension say that a proxy answered, with the HTTP status it gave, and point here.

## What the proxy has to allow

| What                                                      | Why                                                                                                             | In nginx                                                                   |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Request bodies up to `UPLOAD_MAX_MB`, 512 MB by default   | Uploading models and files. Thingport's own nginx takes up to [`UPLOAD_MAX_MB`](upload-files.md#size-limit).    | `client_max_body_size 512m;`                                               |
| Answers that take up to 5 minutes                         | A slow local AI model writing a description or sorting a model into a category                                  | `proxy_read_timeout 300s;`                                                 |
| Uploads to `/api/ap/link/replies/` passed on as they come | [Connected instances](connected-instances.md): a partner behind its router answers through them, files included | `proxy_request_buffering off;` and `client_max_body_size 0;` for that path |

Thingport Grab also sends a model's page with each import, so its requests are often tens of kilobytes. That's well
within any proxy's size limit, yet Nginx Proxy Manager answered them with HTTP 500 for one user until its buffers were
raised ([below](#nginx-proxy-manager)).

## Nginx Proxy Manager

Its defaults cut answers off after 90 seconds, and on some setups it answers Thingport Grab's imports with HTTP 500.
To fix both:

1. Open the proxy host for Thingport, click **Edit** and open the **Advanced** tab.
2. Paste this into **Custom Nginx Configuration**:

   ```nginx
   proxy_buffers 8 128k;
   proxy_buffer_size 256k;
   proxy_read_timeout 300s;
   ```

3. Click **Save**.

Its body size limit is 2000 MB already. With `UPLOAD_MAX_MB` set higher, add a line for it too, such as
`client_max_body_size 4096m;` for 4096.

## nginx

A server block that passes Thingport on with the settings above. Replace `192.168.1.20:8080` with your Thingport
instance's address and port. To serve it over HTTPS as well, uncomment the three `ssl` lines and point them at your
certificate:

```nginx
server {
    listen 80;
    # listen 443 ssl;
    # ssl_certificate     /etc/ssl/certs/thingport.example.com.crt;
    # ssl_certificate_key /etc/ssl/private/thingport.example.com.key;
    server_name thingport.example.com;

    # At least UPLOAD_MAX_MB, Thingport's own limit (512 MB by default).
    client_max_body_size 512m;

    location / {
        proxy_pass         http://192.168.1.20:8080;
        proxy_http_version 1.1;
        proxy_set_header   Host              $host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
    }

    # Only needed for connected instances.
    location ^~ /api/ap/link/replies/ {
        proxy_pass         http://192.168.1.20:8080;
        proxy_http_version 1.1;
        proxy_set_header   Host              $host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
        client_max_body_size 0;
    }
}
```

In other proxies, look for the same three settings: the largest request body, how long it waits for an answer, and
whether it holds an upload back until it's whole.

## What the errors mean

| The message says                                         | What happened                                                                        | Fix                                                                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A proxy answered with HTTP 500, 400, 403                 | The proxy turned the request down, or put its own error page in place of Thingport's | Its error log says why. In Nginx Proxy Manager, add the [lines above](#nginx-proxy-manager). Turn its own error pages off (`proxy_intercept_errors off;`). |
| Too large (HTTP 413)                                     | The request was bigger than the proxy's body size limit                              | Raise it to at least `UPLOAD_MAX_MB`, 512 MB by default (`client_max_body_size 512m;`).                                                                    |
| Larger than … MB, the most this Thingport instance takes | The upload was over Thingport's own limit, not the proxy's                           | Raise [`UPLOAD_MAX_MB`](upload-files.md#size-limit), and the proxy's limit with it.                                                                        |
| Isn't answering (HTTP 502 or 503)                        | Thingport is starting up or stopped, or the proxy points elsewhere                   | Check that Thingport's containers are running (`docker compose ps`) and the proxy's address and port.                                                      |
| Took too long (HTTP 504)                                 | The proxy stopped waiting before Thingport answered                                  | Raise its timeout to 5 minutes (`proxy_read_timeout 300s;`).                                                                                               |
