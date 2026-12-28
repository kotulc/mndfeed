# What an index answers

Everything is JSON over GET, except the ping. A public index lets any site's pages ask. A private one needs a sign-in,
or the header `Authorization: Bearer <key>`.

| Address | Answers |
|---|---|
| `/api/search?q=&limit=&site=` | Pages, best first, in [mndsite's search contract](https://kotulc.github.io/mndsite/specifications/global-search/) |
| `/api/network` | The network and its sites |
| `/api/activity?limit=&site=` | What is new: sites that `joined`, pages `added` or `updated`, and each dated page as a `post` |
| `/api/charts` | Every deck, with the page that shows it |
| `/api/model` | The network as an mndflow workspace |
| `/feed.json` | The activity as a feed, for any reader. A home site's own `feed.json` comes first |
| `/health` | `{"ok": true}` while it runs |

## Telling the index of a site

`POST /api/ping` with `{"url": "https://example.org/my-site/"}`. A site in the index is read again. Any other is asking
to join, and is let in only if it names the index:

- in `mnd.json`, as `"network": "https://index.example.org/"`. mndsite writes this from its `network` setting
- or on its first page, as `<link rel="mnd-network" href="https://index.example.org/">`

The answer says `approved` or `pending` (status 202), or an `error` in plain words.

## What is read from a site

| File | For |
|---|---|
| `mnd.json` | Who the site is, its network, app and charts |
| `site-meta.json`, `search-index.json` | Its pages and their words |
| `sitemap.xml`, else links from the first page | The pages of a site not made with mndsite, up to 200 |

Sites are read about once an hour, and when they ping.
