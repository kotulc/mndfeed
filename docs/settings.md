# Settings

An index is set up by one file, `mnd.yaml`. Every setting has a default, so a list of sites is enough.

```yaml
title: My network
projects:
  - ../my-project                       # a folder on this machine
  - https://example.org/other-project/  # a site that is online
```

| Setting | Default | Is |
|---|---|---|
| `title`, `description` | `My network` | What the network is called |
| `url` | `http://localhost:4200/` | The index's public address. Others join by naming it, so it must be right |
| `port` | `4200` | Where it listens |
| `home` | none | The site shown at the front, as a folder or address |
| `projects`, `studies`, `sites` | none | The sites, in three lists that pages can show apart |
| `join` | `approve` | `approve`: you let each new site in. `open`: any site that names this index is in. `closed`: only you add sites |
| `trust` | none | Addresses whose sites join without waiting, such as `https://kotulc.github.io/` |
| `access` | `public` | `private` shows nothing without a key |
| `explorer` | mndflow's app | The app that draws the network, or `false`. A network that serves mndflow uses its own |

## A site in a list

A folder or an address, or a few lines:

```yaml
projects:
  - at: ../my-project
    live: https://example.org/my-project/   # used where the folder is not, such as online
    name: tool                              # its address here: /tool/
    title: My tool
    description: What it is for
    look: own                               # keeps its own theme; others wear the home site's
```

`mnd` (in mndspace) builds folders before serving them. On its own, mndfeed serves a folder that holds an `index.html`.

## Set by the host

These win over the file, so one folder runs both here and online.

| Variable | Sets |
|---|---|
| `MND_URL` | `url`. Render, Railway and Fly are recognised without it |
| `PORT`, `HOST` | Where it listens. A local index listens to this machine alone |
| `MND_JOIN`, `MND_ACCESS` | `join` and `access` |
| `MND_ADMIN_KEY`, `MND_READER_KEY` | The keys, 16 characters or more. Otherwise they are made on the first start |
| `MND_DATA` | The folder for the index and keys; `.mnd` by default. Put it on a disk that lasts |
| `MND_TRUST_PROXY` | `1` behind a proxy of your own, so limits count readers and not the proxy |
| `MND_RUN_AS` | A user's number to run as, when started as root in a container |

## What to keep

The data folder holds `index.db` and the keys, or `published.db` for [a network of files](api.md#files). Pages can be read again, so losing it costs only the sites that joined,
your approvals and the history of what was new. Sites in `mnd.yaml` come back by themselves.
