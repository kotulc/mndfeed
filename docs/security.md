# How it is kept safe

**Joining takes no account and no password.** A site is let in only when the site itself names the index. Only its owner
can publish that, so nobody can add someone else's site. With `join: approve` you approve each one as well, and by default nobody can ask. A site leaves by taking
the line out.

**What sites say is never trusted.** It is kept as text of a limited length. A site can only add pages under its own
address, and only web addresses are kept as links. The index's own pages show it as text and run no code but their own.

**Reading other sites cannot reach your network.** Addresses are checked as each connection is made, and again on each
redirect, so a name cannot be switched to an inside address in between. Time, size and redirects are limited. Only an
address you typed yourself may be on your own network, and cloud machine-credential addresses are never read.

**Managing takes the admin key.** Keys are random, kept in files only you can read, and compared in constant time.
Signing in sets a cookie scripts cannot read. Changes are accepted only from the index's own pages, and guessing is slowed.

**A local index stays local.** It listens to your machine alone, and other sites open in your browser cannot read it.

## What to know

- **Folders you list are trusted.** They are served from the index's own address, so a script in one can act as you while
  you are signed in to manage. List folders you would run yourself. Sites that join are only ever linked to.
- **Use HTTPS online.** Render, Railway and Fly do this for you. On your own machine, put a proxy such as Caddy in front.
- **A search on all sites is sent to the index.** The index does not record searches.
- **A private network hides everything it serves**, but a listed site that is public elsewhere is still public there.
- One process and one file serve a network of hundreds of sites. It is not built to run as several copies at once.
