# BizScope AI preview

## Run locally

From the workspace folder, run:

```powershell
node outputs/server.mjs
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). Choose **Create an account** on the first visit, then sign in. Passwords must be at least 12 characters.

## Map data

The interactive Leaflet map uses the OpenStreetMap tile endpoint and attribution. It initializes after sign-in. **Analyze location** sends one authenticated `POST /api/analyze` request (`POST /analyze` is also accepted) to the Node server. It queries Overpass and caches successful place results in `outputs/data/map-cache/`. Set `MAP_CACHE_TTL_HOURS` to change the default seven-day cache lifetime. Map analysis requires a selected business, customer type, a budget of at least ₹20,000, and setup cost. Click the map to move the pin and pick 500, 1,000, or 2,000 metres before analyzing again.

The current project had no React/Vite or FastAPI scaffold, so the map uses Leaflet directly in the existing HTML app and keeps the existing Node authentication server. No API key is used. OSM tiles and Overpass are public best-effort services and may be unavailable or rate-limited. Place counts are not foot traffic or proof of demand. The app never treats a failed query as zero competitors.

## Changed files

- `index.html` — login-first dashboard, interactive map, pin/radius controls, filters, and mapped scoring.
- `map-client.js` — Leaflet map interactions and authenticated analysis request.
- `map.mjs` — Overpass query, place normalization, distance, scoring, and JSON cache.
- `server.mjs` — serves the map client and authenticated `POST /api/analyze` endpoint.
- `tests/map.test.mjs` — mocked Overpass, score, validation, deduplication, and cache tests.

The local server stores the account email, random salt, and scrypt password hash in `outputs/data/users.json`. It stores only SHA-256 session-token hashes in `outputs/data/users.json.sessions.json`; the HttpOnly session cookie lasts eight hours and survives a server restart. Signing out removes the saved session. The server listens on loopback only. Before deploying publicly, put it behind HTTPS and use a production-grade account store and session handling. Before public use of OSM's standard tile server, publish a contact email and review its current tile usage policy.
