# Settings

The network is the one in `mnd.yaml`, with [MndHub's settings](https://github.com/kotulc/mndhub/blob/main/docs/settings.md). What is
the server's alone is under `feed`:

```yaml
title: My network
projects:
  - https://example.org/my-project/
feed:
  url: https://live.example.org/
  join: approve
```

| Setting | Default | Is |
|---|---|---|
| `url` | `http://localhost:4200/` | The server's own public address |
| `port` | `4200` | Where it listens |
| `join` | `closed` | `closed`: only you add sites. `approve`: you let each new site in. `open`: any site that names this network is in |
| `trust` | none | Addresses whose sites join without waiting, such as `https://example.org/` |
| `access` | `public` | `private` shows nothing without a key |

Members name the hub's own `url` where it has one, and the server's where it has none.

## Set by the host

These win over the file, so one folder runs both here and online.

| Variable | Sets |
|---|---|
| `MND_URL` | `feed.url`. Render, Railway and Fly are recognised without it |
| `PORT`, `HOST` | Where it listens. A local index listens to this machine alone |
| `MND_JOIN`, `MND_ACCESS` | `join` and `access` |
| `MND_ADMIN_KEY`, `MND_READER_KEY` | The keys, 16 characters or more. Otherwise they are made on the first start |
| `MND_DATA` | The folder for the index and keys; `.mnd` by default. Put it on a disk that lasts |
| `MND_TRUST_PROXY` | `1` behind a proxy of your own, so limits count readers and not the proxy |
| `MND_RUN_AS` | A user's number to run as, when started as root in a container |

## What to keep

The data folder holds `index.db` and the keys. Pages can be read again, so losing it costs only the sites that joined,
your approvals and the history of what was new. Sites in `mnd.yaml` come back by themselves.
