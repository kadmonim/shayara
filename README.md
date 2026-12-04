<img src="assets/icon.svg" width="64" height="64" alt="">

# Shayara

Created in [T3 Code](https://t3.codes).

Clock-synced music for a car parade: every phone plays the same moment of the same song.

- Live site: https://shayara.mendye.workers.dev (Cloudflare Workers, personal account)
- Host page: `/host?key=<contents of .host-key>`
- `playlist.json` lists the songs. After changing it, run `npm run import` (downloads each song and cuts it into 10-second pieces in `public/media`), then `npm run deploy`.
- `npm run dev` runs it locally.
