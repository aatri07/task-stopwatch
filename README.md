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
