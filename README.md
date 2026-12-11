# Time Laps

A tap-to-track stopwatch. Tap a big color-coded button when you start something
(Working, Break, Eating, Sleeping, …) and it "laps" the previous activity. The Stats
tab shows a 24-hour bar per day and your average time per day for each activity.

It keeps running even if the app is force-closed: each tap only saves a timestamp,
and elapsed time is always calculated from those timestamps.

## Install on iPhone

1. Open the GitHub Pages link for this repo in **Safari**.
2. Tap **Share → Add to Home Screen**.
3. Open it from the home screen; it runs full-screen and works offline.

All data stays on your device. Use **Settings → Export data** for backups.

## Development

Plain HTML/CSS/JS, no build step. Serve the folder locally, e.g.
`python -m http.server 8765`, then open http://localhost:8765.
When you change files, bump `VERSION` in `sw.js` so installed copies update.

## Sharing today's timeline (optional)

Settings → **Share today's timeline** makes a link anyone can open to see your
timeline for today (activity names and times only). It updates each time you switch
activities. **Regenerate link** turns the old link off immediately; **Stop sharing**
deletes it. This needs your own small, free share server, a Cloudflare Worker in `worker/`.

One-time setup (in a terminal, from this repo):

```sh
cd worker
npx wrangler login                       # opens the browser to sign in to Cloudflare
npx wrangler kv namespace create SHARES  # copy the "id" it prints into wrangler.toml
npx wrangler deploy                      # prints your server address, e.g. https://time-laps-share.<you>.workers.dev
```

Then in the app: Settings → Share today's timeline → paste that address → **Create share link**.

If you host the app somewhere other than `https://aatri07.github.io`, add that site to
`ALLOWED_ORIGINS` in `worker/wrangler.toml` and run `npx wrangler deploy` again.
Shares that aren't updated for 30 days expire on their own.
