# Hardening a deployment that other people can reach

Do this when the host has a public IP or is reachable by anyone but the user. A default local
deployment on a private network does not need it.

## 1. Set the secrets before the first start

Follow https://agenta.ai/docs/self-host/deploy/deploy-remotely.md, section "Step 3: Secure the
Deployment". It covers the database password and the secret keys. The quick start
(https://agenta.ai/docs/self-host/quick-start.md, steps 3 and 4) has the complete list of keys and
the script that generates the keys of the file store.

Two of these cannot be changed freely later:

- Postgres applies its user and password only when it creates its data volume.
- `AGENTA_CRYPT_KEY` protects the stored secrets. After a change, they are unreadable until a command
  encrypts them again, and the command needs the former value. Follow
  https://agenta.ai/docs/self-host/upgrade-and-migrate/replace-crypt-key.md.

## 2. Keep the internal ports on loopback

The Compose files publish Postgres, the file store and the Traefik dashboard on `127.0.0.1` only.
`POSTGRES_PORT`, `AGENTA_STORE_PORT` and `TRAEFIK_UI_PORT` hold a port number and no address. Check
the ports of the running stack with "Remote only" in [test.md](test.md), because an older Compose
file or an override can publish them to the internet.

A Daytona sandbox has to reach the file store from the internet. Do not open the raw port for it.
Publish the store on its own host name, as in https://agenta.ai/docs/self-host/agents/daytona.md,
section "4. Make the store reachable from the sandbox".
