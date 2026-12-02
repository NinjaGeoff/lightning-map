# Strikes ⚡

A personal, ad-free live lightning map. It's a static web app with no framework, no build step, no accounts and no tracking. It's made for an iPhone home screen and works in any modern browser.

- Live strikes from the [Blitzortung.org](https://www.blitzortung.org/) community network, drawn as dots that fade from white to yellow to red over 60 minutes. New strikes pulse briefly.
- A bottom sheet with the nearest strike (distance, direction, how long ago), strike counts within 10/25/50 mi over the last 15 min, and a trend (approaching / steady / moving away).
- A **Storm close** banner when any strike lands within 10 mi in the last 30 min (the 30-30 rule). It can also beep or vibrate, but only while the app is open.
- Rings at 10/25/50 mi, and a toggle between worldwide and near-me views.
- Tap a strike to see its details: distance and direction from you, exact time, how many detector stations picked it up, how long it took to reach you, and its position. Blitzortung's public feed doesn't include polarity or strength.

> **Not a safety authority.** Lightning data © Blitzortung.org contributors, for private and entertainment use only. Detection networks miss strikes and go offline. If you can hear thunder, go indoors.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page shell, loads Leaflet 1.9.4 from cdnjs (pinned, with SRI) |
| `styles.css` | Layout, dark theme, safe areas, reduced motion |
| `app.js` | Websocket + decoder, strike store, canvas layer, stats, location |
| `sw.js` | Service worker: caches the app shell only (never strike data or map tiles) |
| `manifest.json`, `icons/` | PWA metadata and icons (`tools/make-icons.js` regenerates the PNGs from `icons/icon.svg`) |

## Run locally

Any static file server works, for example:

```sh
python3 -m http.server 8080
# open http://localhost:8080/  (add ?debug to log decoded messages to the console)
```

Geolocation and the service worker need `https://` or `localhost`.

## Deploy to GitHub Pages

1. Push these files to the root of a GitHub repository (on the default branch).
2. In the repo, go to **Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**, pick the branch and `/ (root)`, then **Save**.
3. After a minute the site is live at `https://<your-username>.github.io/<repo-name>/`. All paths are relative, so the subfolder is fine.

GitHub Pages sites are public even if the repo is private (private-repo Pages needs a paid plan). Nothing secret is in the app, and your location never leaves your browser.

**Updating:** after changing files, bump `CACHE` in `sw.js` (for example `strikes-shell-v2`). Open the app twice: the first launch fetches the update in the background, and the second one uses it.

## Add to iPhone home screen

1. Open the GitHub Pages URL in **Safari**.
2. Tap **Share** (the square with the arrow), then **Add to Home Screen**, then **Add**.
3. Launch **Strikes** from the home screen. It opens full screen with no browser bars.
4. Tap the location button in the bottom sheet, then **Use my current location**, and allow access. You can also search for a city or tap a spot on the map. If you don't set one, the app uses central Arizona.

Notes for iPhone:
- iOS Safari doesn't support vibration from web apps. The alert uses a short beep instead, and only while the app is open with the ringer on. Tap the bell once to turn alerts on, because iOS needs that tap to allow sound.
- The connection pauses whenever the app is in the background, to save battery. When you come back, the sheet notes any data gap, since strikes during that time weren't received.

## Data and privacy

- **Lightning:** `wss://ws1|ws7|ws8.blitzortung.org`. The app picks one at random and fails over to the others with exponential backoff. Messages are LZW-style compressed JSON with `time` (ns), `lat`, `lon`, `alt`, `pol`, `mds`, `mcg`, `status`, `region` and `sig[]`. Only `time`, `lat` and `lon` are used. Please respect Blitzortung's terms: keep this private and non-commercial, and keep the attribution.
- **Map:** OpenStreetMap standard tiles, darkened with a CSS filter. (CARTO's dark basemap now requires an API key.) Follow the [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/): light personal use, with attribution.
- **City search:** only the text you type goes to [Open-Meteo geocoding](https://open-meteo.com/en/docs/geocoding-api).
- **Stored in your browser (localStorage):** your location, the worldwide/alert toggles, and up to an hour of nearby strikes, so a relaunch isn't blank.

## Performance

The app keeps only strikes within 300 mi of you, plus strikes in the visible area in worldwide mode, each list capped at 4,000. It prunes every 4 s and draws everything on a single canvas layer, so there's no DOM element per strike.
