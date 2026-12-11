# Quiet Storm Sports on Railway

QSS runs as one persistent Node.js service on Railway. It receives Streamlabs events on the server and pushes state to the overlay and controller through server-sent events. An overlay tab is not required to collect events.

## Run

Use Node.js 22 or newer. Run `npm ci`, then `npm start`. The service listens on `PORT`, defaulting to 3000. `/health` is the Railway health check. The public overlay is `/qss-overlay`. The private controller is `/qss-control?key=<control key>`.

## Persistent data

Mount a Railway volume at `/data` and set `QSS_DATA_DIR=/data`. The service writes state and encrypted connection settings beneath `/data/qss-overlay`. Writes use private file permissions and atomic renames. State mutations are serialized, so overlapping support events and subscriber syncs preserve each other's changes.

Required private settings are `QSS_CONTROL_SECRET` and `QSS_STREAMLABS_ENCRYPTION_KEY`, a base64-encoded 32-byte random key. Set `QSS_STREAMLABS_ORIGIN` to the Railway HTTPS origin. `QSS_BRIDGE_SECRET` protects the optional Studio/recent-event bridge. The Streamlabs socket and YouTube API credentials stay encrypted on the volume and are not returned to the browser.

For a one-time migration, `QSS_INITIAL_STATE_JSON`, `QSS_INITIAL_CONFIG_JSON`, and optional `QSS_INITIAL_OAUTH_JSON` seed missing files only. Existing volume data always wins on subsequent deploys. Preserve the original control key when importing its encrypted configuration. Migration values must be private service variables and must never be checked into Git.

## Streamlabs

The background listener reconnects when connection settings change. YouTube free subscribers display `NEW SUB` and `SUB`. Super Chats and Super Stickers display their supplied currency amounts. Membership gifts display the giver and gift count. Formatted membership prices appear only when supplied by Streamlabs, otherwise membership duration/status is shown. Test, preview, and replay alerts are ignored. The newest three received support events appear at the top of the overlay.

Socket access can use an existing Streamlabs Socket Token. OAuth is optional, uses only `socket.token`, and stores account credentials encrypted. Register new OAuth applications with the Railway website and callback URL shown in the controller.

## Deployment

Repository branch: `qss-railway`. Railway root directory: `/qss-live-connect`. Start command: `npm start`. Mount: `/data`. Use one replica for the local durable data store. Disable service sleep so the event listener stays connected.

The Railway app has no dependency on Vercel functions, storage, or credentials. Previous hosting source remains in Git history for migration reference.

## Validation

Run `npm test`. The suite covers credential encryption, OAuth permissions and browser binding, private control access, gift counts and currency, deduplication, event bursts, server event reception, migration, restart persistence, and live push delivery.

## Combined PRP and QSS remote

`/lower-third-control` hosts the combined remote, with PRP Lower Third and QSS tabs. The PRP controls continue to use the existing Ravens service and its saved lower-third data. The QSS tab lazily loads the full QSS controller. The Ravens service does not need to restart when this remote is updated.

Set `PRP_REMOTE_ORIGIN` to the Ravens service HTTPS origin. Set `PRP_CONTROL_SECRET` through the Railway reference `${{ravens-live-tracker.CONFIDENCE_CONTROL_SECRET}}`. The private PRP credential stays on the server. Existing PRP or QSS private links can unlock a twelve-hour encrypted session. Successful login removes the key from the page URL. The public sign-in page never contains the QSS control URL or either private key.

Super Chats replace only the Road to 10K card for ten seconds. Cards queue in arrival order and expire by server timestamp, so refreshes do not replay historical donations. Sender, formatted amount and comment are retained. Provider color/tier wins. USD fallbacks: below $2 blue, $2 cyan, $5 green, $10 yellow, $20 orange, $50 magenta, $100+ red. Foreign currency without provider tier/color uses a neutral card rather than guessing exchange rates. Preview Super Chat opens an isolated browser-only demo and never writes a supporter or donation.

Supporter photos retain provider image URLs and channel IDs. A missing image is resolved by channel ID through the configured YouTube API, asynchronously and with a one-day cache. Missing/private/unavailable photos fall back to initials. Legacy supporters without a stored channel identity cannot be reliably backfilled by display name. The topic-only purple glow breathes on a nine-second cycle and respects reduced motion.

Memberships and gifted memberships share the ten-second goal-card alert queue with Super Chats. Purple welcome cards use the recipient identity for individual gifted-membership events, and credit the gifter/count for aggregate gift bundles without recipient details. The Preview Membership button opens an isolated ten-second demo without writing live state.

Studio Subscriber Sync extension: install the downloadable qss-studio-sync.zip unpacked in Chrome. The remote issues a revocable, channel-scoped encrypted connection code, usable only by /api/studio-count for fresh exact count samples. Reader scans only the full Studio SUBSCRIBERS exploration report and rejects abbreviated/ambiguous numbers. Extension sends count changes every ~2 seconds and a 15-second heartbeat, subject to browser throttling. While Studio is fresh, public subscriber alerts do not also increment the count. See studio-extension/INSTALL.txt. Google credentials never leave Chrome. This is a DOM bridge, so Studio UI changes may require updates.

## PRP lower thirds

`/prp-overlay` shares QSS's live supporter feed, exact subscriber count, and ten-second Super Chat/member/gift queue. It uses the original PRP cloud logo and Purple Reign Podcast branding. PRP topics, ticker, breaking-news state and visibility continue to come from `PRP_REMOTE_ORIGIN`. A durable cached rundown keeps the last title available during a reconnect. While the PRP overlay or remote is open, its rundown is refreshed once per second, and support changes push immediately.

PRP accent, goal target, and visibility toggles for supporters/goal/ticker are separate durable settings under `/data/prp-overlay`. The combined remote's PRP tab controls these settings at `/api/prp-control`, protected by the same private remote session. Count adjustments and supporter edits apply to the shared channel feed. Preview Super Chat, Membership, and Gift Bundle links affect only the preview browser and never write live events.

The Ravens service's existing `/lower-third` page embeds the new `/prp-overlay` so existing EVMux sources keep their URL. The original PRP APIs and rundown remain available to existing controllers.

## QSS Happy Hour

The QSS remote has a Happy Hour section for the small animated bar above the lower third on the right. The feature starts off; enabling it shows the counter and counts new qualifying events from the existing Streamlabs connection. Off hides the counter and pauses counting without clearing it. Reset episode starts a fresh count, and +1/Undo let the host correct it manually. A single Super Chat of at least $9.99 USD, direct tip of at least $10 USD, or batch gift of at least two memberships adds one. The two dollar thresholds are editable. Individual gift recipients, regular subscribers, ordinary memberships, repeat alerts, and Super Stickers do not increment it. Neither the PRP overlay nor the supporter ticker changes.
