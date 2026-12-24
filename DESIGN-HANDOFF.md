# Podbud: design selection

Start at `index.html`. Each design is also a standalone HTML page under `designs/`. The four options share the same library and interaction code so the decision is about layout, information hierarchy and how the player feels, rather than which demo has more features. The prototypes share local demo state; switch layouts from Settings → Appearance during playback. You can still shortlist two in the gallery and compare them.

| Design | File | What to judge |
| --- | --- | --- |
| Edition | `designs/edition.html` | Is reading the latest from a few pinned shows the easiest way to decide what to play? |
| Receiver | `designs/receiver.html` | Are playback controls easy to find and use with one hand, especially in low light? |
| Index | `designs/index.html` | Does a compact, organized workspace make choosing an episode and managing Up Next quicker? |
| Sleeve | `designs/sleeve.html` | Can you identify the show you want by its artwork before reading the title? |

## Try each design

1. Resume *129 Cars*. Try 1.25× and 1.4×. Find your configurable skips.
2. From a pinned show, find an episode. Add it to Up Next and change the queue order.
3. Favorite an episode and try saving it for later. Find the episode again via its library filter. Repeat at a narrow phone width and on desktop.

The clock, progress, selected speed, queue, favorites, demo download state, and settings are local to the browser. No actual episode audio, DSP, feed ingestion, file download, LAN changes or cross-device sync is implemented or implied. The public-directory search operates on a fixed four-show sample. An RSS URL is stored only, never fetched. *129 Cars* is a real This American Life episode; the other shows and episode titles are illustrative fixtures. Cover illustrations are original study art, not publisher artwork. The gallery images are previews; open the linked HTML to use the controls.

## Continue with another model

The listener chose all four as selectable layouts. The production player reuses their original markup and styles but owns one shared audio element, library, queue, and listening state. Read `PRODUCT.md` for scope and `RESEARCH.md` for iPhone limits. Verify background playback, lock-screen controls, queue advancement and offline seeking on a physical iPhone before making reliability claims.
