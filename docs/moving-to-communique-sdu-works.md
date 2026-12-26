# Moving the reader site to communique.sdu.works

Render keeps hosting the site. The new address only points to it, so nothing on the firm's website
changes. flipcraft.onrender.com carries on working; leave it switched on, since links already shared use it.

## Order of steps

1. Render > flipcraft (the static site) > Settings > Custom Domains > add `communique.sdu.works`.
2. DNS for sdu.works (the firm's IT): one CNAME record, name `communique`, value `flipcraft.onrender.com`.
   If sdu.works has CAA records, they must also allow `letsencrypt.org` and `pki.goog`.
3. Render > Custom Domains > Verify. Render makes and renews the https certificate itself.
4. Open https://communique.sdu.works/library/monthly-communique and check it loads and signs in.
5. Only then set the values below and deploy the API first, then the site.

## What is tied to the old address

| What | What it needs | When |
| --- | --- | --- |
| Links in shares, invitations, sign-in and reset emails, calendar files, the home-screen icon | `FRONTEND_URL=https://communique.sdu.works` on the API | Step 5 |
| Old links, bookmarks and installed icons | `REACT_APP_SITE_URL=https://communique.sdu.works` on the site: the old address then sends people to the same page on the new one | Step 5 |
| The API accepting the new address (CORS) | Nothing while the live value is `*` (it was on 26 Dec 2026). If it is ever narrowed, list both addresses | Check at step 4 |
| Readers' and colleagues' sign-ins | Browsers keep these per address, so everyone signs in once more. Accounts, desks and comments are on the server and stay | Tell people |
| Phone and computer notifications | Allowed per address, so each person switches them on again | Tell people |
| Settings kept only in the browser (topics picked without registering, tour seen) | Start afresh | Nothing |
| Short share links (`flipcraft-api-sg.onrender.com/s/...`) | Keep working. To show the firm's address: on the site add a rewrite `/s/*` to `https://flipcraft-api-sg.onrender.com/s/*` above the `/*` rule, test one link, then set `SHORT_BASE=https://communique.sdu.works/s` on the API | Any time after step 5 |
| Android app | Version 1.0 opens the new address in the browser instead. The source accepts both addresses; change `HOME` in `MainActivity.java`, raise the version and build again with the same key | Same day |
| `shortlinks/index.html` | Unused today; change its two links if that site is ever made | If used |
| The firm's issue email and Teams or WhatsApp posts | Use the new link from then on | Next issue |

To undo step 5, remove the two values and deploy again.
