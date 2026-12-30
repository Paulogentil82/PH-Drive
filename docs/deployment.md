# PH Drive deployment

The Docker build uses pinned multi-platform image digests and the committed bun.lock.
Use Bun 1.4.2 to update dependencies; commit package.json and bun.lock together.
Verify with bun install --frozen-lockfile, bun run lint, bun run build and the Vitest suite using Node.

## Private server deployment

Set PH_DRIVE_BIND_IP to the server's private Tailscale address before running Compose.
The compose file intentionally requires this value; do not bind to all interfaces.
Run docker compose config to validate the configuration and docker compose build web to build.
Before starting, reconcile the existing /srv/ph-server/compose/ph-drive deployment to avoid a container-name or port conflict. Preserve the previous image and configuration for rollback.
This change does not deploy or restart any service.

## Edge configuration

HTTPS redirect and security headers are configured as hostname-scoped Cloudflare rules for drive.phpersonalmg.com.br, not by this container.
Keep those rules in place. The CSP allows the PH Drive Supabase project and OpenStreetMap tiles; update the edge policy when changing these dependencies.
Do not commit credentials, Supabase service-role keys or local environment files.