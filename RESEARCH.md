# Can a home-hosted web app replace my podcast player?

## Recommendation

Start with a responsive web app if the listening routine is “choose something, press play, pocket the phone.” One URL can serve the desktop interface and the installed iPhone app. Two requirements would change that recommendation: new episodes must already be on the phone without opening the app, or the listener must browse the library in a dedicated CarPlay app. Decide those before investing in the player.

## What the platform supports

| Listening situation | What that means for this app |
| --- | --- |
| Install on iPhone | Safari offers **Share → Add to Home Screen → Open as Web App**. No App Store distribution is needed. For offline support, serve the app at an HTTPS address the phone trusts, not a plain HTTP address on the LAN. HTTPS does not require exposing the service publicly. [Apple’s installation guide](https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios) · [Service worker requirements](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/register) |
| Lock the screen during an episode | Safari supports Media Session, so a web player can identify the episode and respond to system playback controls. That alone doesn’t prove the next episode starts while locked or that playback recovers from a call. [Apple’s Media Session explanation](https://developer.apple.com/videos/play/wwdc2021/10189/?time=170) · [Historical standalone-player issue](https://bugs.webkit.org/show_bug.cgi?id=261858) |
| Save an episode for a flight | A web app can store audio and its interface on the device. Storage is best-effort by default. The app can request persistence, but WebKit decides whether to grant it. A server download is not a phone download. Only label an episode available offline after its complete local copy exists. [WebKit storage policy](https://webkit.org/blog/14403/updates-to-storage-policy/) |
| Expect a fresh episode in the morning | The home server can check feeds overnight. Safari on iOS does not implement Periodic Background Sync, so don't promise the closed phone app will wake on schedule and download the audio before the listener leaves home. [MDN compatibility data](https://github.com/mdn/browser-compat-data/blob/main/api/PeriodicSyncManager.json) |
| Browse shows on the car dashboard | A dedicated CarPlay audio interface requires a native app and the CarPlay audio entitlement. That's a different requirement from hearing phone audio through the car speakers. [Apple’s CarPlay audio entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.carplay-audio) |

## What to prove on the listener’s iPhone

These are proposed checks, not test results. Run the relevant ones on the installed Home Screen app, not just in a desktop simulation:

- Start a short episode, lock the phone, use headphone pause/resume, and let it cross into the next episode without unlocking.
- Interrupt playback with a call. Confirm the player keeps the position and can resume when the listener wants it to.
- If offline listening is required, save an episode, enable airplane mode, reopen the app from its icon, and seek near the end. A buffered opening minute is not proof of a download.
- If cross-device resume is required, listen offline on the phone, reconnect, and resume on desktop at the last position. If remote streaming is required instead, try starting an uncached episode on cellular away from home Wi-Fi.

## Requirements interview

Already specified: one listener; a simple, carefully designed app; home hosting; iPhone-first interaction and a useful desktop view from one codebase. The web/PWA choice is a preference pending the listening requirements above.

Questions to settle, in order:

1. What does a normal listening session look like, what does the current player get wrong, and which actions must work with the phone in a pocket or without a connection?
2. Where do shows come from? Identify public or private feeds, importing an existing library, and whether finding new shows belongs in this app. No private feed URLs are needed for planning.
3. How is the next episode chosen? Decide among new releases, returning to a show, a manual queue, and resuming something unfinished. Identify the few player controls the listener actually uses.
4. What is the desktop for? Decide what must follow the listener across devices, what must be backed up, and whether the service needs to be reachable away from home.
5. What would make the interface easy to use or irritating? Gather concrete examples, content density, readability and accessibility needs, and any visual references. Agree on one representative task and content set for comparing all four mockups.
6. Record the must-haves, explicit exclusions, deployment constraints, and observable criteria for success. Get approval before building anything.

The next design deliverable is four distinct, clickable HTML mockups usable at phone and desktop sizes, not screenshots or four color variations. The listener chooses one or two before implementation. No design has been selected.
