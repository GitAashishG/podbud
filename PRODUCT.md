# Podbud

<!-- impeccable:product-schema 1 -->

## Platform

web

## Purpose

A home-hosted podcast player for one listener who currently uses Pocket Casts. One codebase serves an installable iPhone app and a desktop web interface. The listener subscribes to many shows but keeps up with a few. No sign-ups, user management or account isolation are needed; this does not imply that listening data should be publicly accessible.

## Listening requirements

- For news, find the newest episode first. For a show such as *This American Life*, browse and pick a particular episode without having to play through the backlog.
- Maintain a queue. Support variable playback speed, including 1.25×, 1.3×, 1.4×, 1.5× and 1.6×. Let the listener configure forward and backward skips, including 30 seconds in either direction.
- Sync listening status and playback position between iPhone and desktop. Resume close to the saved position; a short context rewind of about 10–15 seconds is welcome. Exact rewind behavior is open.
- Continue listening with the phone locked. Make it easy to resume after leaving or connecting to a car. Do not require automatic playback when a car connects. The listener also uses a car without CarPlay.
- Support deliberate downloads for spotty connections, manual deletion and optional automatic deletion of played downloads. Scheduled phone downloads are not required now. A dedicated CarPlay app is desirable later, not a reason to block the web app. See `RESEARCH.md` for platform limits and proposed device tests.

## Library and player choices

- Home prioritizes pinned shows and their latest episodes, with one-tap Resume. The full subscription library stays accessible without dominating Home.
- Start with the short library curated by the listener. Find a Show searches public directories and checks that results have usable audio RSS before offering Follow. Pasting a public feed URL remains available. No bulk import, private feeds, or automatic subscriptions from search.
- Include a sleep timer, favorites and filters. Per-show speed, chapter navigation, trim silence and voice boost are outside the first release.
- On iPhone, a shared floating dock gives Home, Library, Up Next and Downloads one-tap access in every layout. Now Playing follows the listener off Home. Pinned shows open their available episodes, newest first, with All selected. Episode-row swipes reveal actions without committing them; the same actions are available without swiping.
- Show real download progress in Downloads and the episode surface, with a way to cancel. Downloads and saved audio remain usable on offline launch, and offline playback position syncs once the server is reachable again.
- Settings offers **Install Podbud** with the browser install prompt when available and platform-specific instructions otherwise. It is hidden in the installed app.

## Layouts

Edition, Receiver, Index, and Sleeve are all selectable from Settings → Appearance. Layout choice stays on the device. Changing it must preserve the player and its position, queue, and listening state. Use the existing HTML prototypes as the visual source for all four directions.

## Release and data

Deploy behind private HTTPS, reachable from the LAN and the listener’s private remote connection. No public forwarding is needed. The server persists library metadata and listening state, not audio files. Stream from publishers; store offline downloads on the requesting device. If a publisher does not permit direct browser downloads, a bounded, stateless fallback can relay the existing enclosure without archiving it.

Prioritize continuous background playback, speed, and resume over silence trimming or voice boost. Optional processing is not a first-release requirement. Confirm lock-screen audio, headset controls, interruption/resume, queue advancement, and airplane-mode reopen/seek on a real iPhone; desktop automation is not device acceptance.

## Stack

Delegated: Node.js and SQLite for a small single-container service, browser-native HTML/CSS/JavaScript and a service worker for one codebase. No backend account system; the private ingress is the access boundary.
