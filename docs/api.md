# What an index answers

Everything is JSON over GET, except the ping. A public index lets any site's pages ask. A private one needs a sign-in,
or the header `Authorization: Bearer <key>`.

| Address | Answers |
|---|---|
| `/api/search?q=&limit=&site=` | Pages, best first, in [mndsite's search contract](https://kotulc.github.io/mndsite/specifications/global-search/) |
| `/api/network` | The network and its sites |
| `/api/activity?limit=&site=` | What is new: sites that `joined`, pages `added` or `updated`, and each dated page as a `post`. What a site adds or changes in one day (UTC) is one entry, and `count` says how many pages |
| `/api/tags` | Every tag, with the sites that use it: how many pages each, and the names of the first few |
| `/api/charts` | Every deck, with the page that shows it |
| `/api/system?relations=&near=` | Every site's [system cards](#cards) as one system, in the shape of a site's `system.json` |
| `/api/pages?site=` | One site's folders and pages in the same shape, with the links between them as lines |
| `/api/model` | The network's sites and pages as an mndflow workspace |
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
| `mnd.json` | Who the site is, its network, app, system cards and charts |
| `site-meta.json`, `search-index.json` | Its pages and their words |
| `system.json` | Its system cards, at the address `mnd.json` gives as `system` |
| `sitemap.xml`, else links from the first page | The pages of a site not made with mndsite, up to 200 |

Sites are read about once an hour, and when they ping.

## One system from every site's cards [#cards]

`/api/system` puts the system cards of all sites together:

- The home site's cards are the first layer.
- Where one home card holds all the rest, so are the cards inside it.
- A site called the same as one of those cards is that card. The site's own cards are inside it, and what the site says
  of itself wins.
- Any other site is a card of its own, with its cards inside. Then `home` names the card that holds the home site's, for a drawing to open in.
- A site's pages stand in its card as `pages`: how many, the largest by name, and `at`, the address to read them all from. Pages about its
  cards are left out, being cards already.
- A site's presentation is its card's `deck`, where the card names no other.
- A card that one site only names, such as `depends on: Ledger`, is the card of that name on another site.

Its lines come from what the cards say. Where no card says how two sites relate, the links between their pages do, as lines of the
kind `link`. The home site's `relations.md` names and
colors the relations for every site. Without one, those the sites define are used, else the standard ones.

| Ask for | With |
|---|---|
| Some relations only | `relations=embeds,builds`, by the names in the system's `relations` |
| What is around one card | `near=ledger`: the card, what it holds, and what it works with. A 404 when there is no such card |

`explorer`, in `/api/network`, is where to see it as a diagram.
