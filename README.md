# Podbud

Podbud is a private, single-listener podcast app for desktop browsers and the iPhone Home Screen. Find a show or paste its public RSS feed, pin your regular shows, and keep a shared queue and listening position. Settings → Appearance offers Edition, Receiver, Index, and Sleeve. The layout belongs to the device; switching it leaves playback running.

## Run locally

Use Node.js 24 or later. Run `npm ci` and `npm start`, then open `http://127.0.0.1:8787/`. `npm test` runs the focused backend and offline tests. Run `npm run test:media-resume` for the browser checks covering two-client Media Session resume, mobile navigation, swipes, download progress, and offline reopen and reconnect; set `CHROME_PATH` if Chromium is installed outside the default location. The default database is inside `data/`. Set `PODBUD_DATA` to change the directory. Run `python3 -m http.server 8471 --bind 127.0.0.1` instead to browse only the original design gallery at port 8471.

## Install on your device

Open **Settings → Install Podbud**. On iPhone, Podbud shows the Safari steps to add it to your Home Screen. On Android and desktop, it opens the browser’s install prompt when available and shows manual steps otherwise. The option is hidden in the installed app.

## Private deployment

Build the image on the Coolify host with `docker build -t podbud:0.1.7 .`, then deploy `compose.coolify.yml`. The service uses the local image. In Coolify, configure a service URL for the private hostname on container port `8787`, and set `PODBUD_ORIGIN` to the exact HTTPS origin the browser uses, without a trailing slash (for example, `https://podbud.example.com`). Keep the `/data` volume across updates and back it up with a SQLite-consistent snapshot.

Podbud has no account authentication. Keep the deployment behind a private network or an authenticated reverse proxy; do not expose its container port directly. Preserve the service worker’s origin when updating the app.

Find a Show uses Apple’s public podcast directory and gpodder.net. It checks candidates for an audio feed before showing a Follow button. Search does not subscribe or change the library. You can also paste a public RSS URL, including a publisher feed not indexed by either directory.

Podbud streams from publishers. Downloads are saved into the device’s browser storage. When a publisher blocks a browser download, Podbud can relay the existing enclosure without writing the audio to disk. A downloaded episode lasts until you delete it, optional played-file cleanup removes it, or the browser evicts its storage. The database holds show metadata, listening progress and preferences, never downloaded audio. The service worker caches the app shell; bump the shell version when releasing changed assets, without changing the separate audio cache.

## iPhone acceptance

1. With your private network connection active and Wi-Fi off, open your Podbud HTTPS URL in Safari. Use Share → Add to Home Screen → Open as Web App. Open the installed icon.
2. Add and pin a show. Start an episode, choose 1.25× or 1.3×, lock the screen, and use headphone play/pause and skip. Let an episode end while locked with another in Up Next. Try a call or other audio interruption and confirm the player keeps its place.
3. Switch layouts during playback. Stop on iPhone, then reopen the app on desktop. Resume near the saved position (Podbud rewinds up to ten seconds on a fresh resume).
4. Tap a pinned show’s name or artwork to browse episodes, newest first. Swipe a row right to reveal Up Next or left to reveal Download and Mark played. Nothing changes until you tap an action. The episode’s Actions button works without swiping.
5. Start a download, switch to Downloads in the bottom dock, and check its live progress. Try cancelling, then save an episode completely. Turn on airplane mode, close and reopen from the Home Screen, tap Downloads, play the saved episode, and seek well past the opening minute. Turn networking back on but leave Tailscale disconnected briefly; playback and position should stay available. Reconnect Tailscale and verify the playback position reaches desktop. Try removing a download, then try optional cleanup when an episode finishes.

If an existing Home Screen installation still shows the old icon, Safari may keep that icon until the web app is added again. Test from Safari or leave the existing installation in place until any offline downloads are no longer needed.
Background automation, native CarPlay browsing, trim silence, and volume boost aren’t part of this release.
