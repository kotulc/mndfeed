# MndFeed
The optional live server of a network made with [MndHub](https://github.com/kotulc/mndhub). A published hub is files, and needs no
server. Add this one for what files cannot do:

| Need | How |
|---|---|
| A private network | Nothing is shown without a key |
| Sites that join by themselves | A site names the network, and you let it in |
| News at once | A site pings when it is published, and is read again |
| A search index too large to send to each reader | It is searched here |

## Run it
You need Node 22.16 or later.

```bash
npm install
npm run demo       # the MndSpace suite, at http://localhost:4200
```

For your own network, put this package beside its `mnd.yaml`, and run `npx mndfeed start`. `compose.yaml` runs it in a container.

| Command | Does |
|---|---|
| `mndfeed start` | Reads the sites, then answers |
| `mndfeed list` | The sites, and those waiting |
| `mndfeed approve`, `mndfeed block` | Lets a site in, or keeps it out |
| `mndfeed key` | The admin key |

[Settings](docs/settings.md) · [What it answers](docs/api.md) · [Security](docs/security.md)
