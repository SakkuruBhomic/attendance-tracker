# Attendance Tracker — Vignan IT

A product-grade student attendance application and what-if class simulator for students of Vignan Institute of Technology & Science ([webprosindia.com/vignanit](https://webprosindia.com/vignanit/)).

## How it works (5 lines)

1. Student enters their Student ID and portal password on the site over direct HTTPS.
2. The serverless backend (`api/attendance.js`) logs in using the portal's native AES-128-CBC encryption.
3. It fetches attendance data from the internal `ShowAttendance` AJAX endpoint and parses the table with Cheerio.
4. The backend immediately logs out of the session and returns clean JSON to the client.
5. The frontend renders an animated radial meter, status chips, and an interactive **What-If Class Simulator**.

## Key Features

- **Product-Grade Motion**: 60/120 FPS spring transitions, animated radial gauge, skeleton shimmer, and recoil shake on error. Respects `prefers-reduced-motion`.
- **What-If Class Simulator**: Tap any subject to simulate attending or missing upcoming classes with live projected percentages and exact target requirements.
- **Detention Threshold Alerts**: Clear status badges for Critical (<65%), Borderline (65–75%), and Safe (≥75%) with calculated buffers ("Can skip 4 classes" / "Must attend 2 more").
- **Dark-First Dual Theme**: Electric Emerald (`#00F298`) on obsidian with an instant manual switch to crisp slate light mode.
- **Opt-in "Remember Me"**: Encrypts and caches attendance snapshot locally without ever storing the password. Includes one-tap "Clear My Data".
- **Zero Ads, Zero Trackers**: Unlike typical student trackers with banner ads, this app runs zero analytics, zero trackers, and 100% private.
- **Installable PWA**: Includes web app manifest and service worker caching static assets only (API calls are strictly network-only).

## Local Development

```bash
# 1. Install dependencies
npm install

# 2. Add test credentials
cp .env.example .env.local
# Edit .env.local and fill TEST_STUDENT_ID and TEST_PASSWORD

# 3. Start the dev server
npm run dev          # → http://localhost:8080

# 4. Run the API test (in another terminal)
npm run test:api

# 5. Capture all automated screenshots (optional)
node scripts/capture-all-screenshots.mjs
```

## Deploy to Vercel

```bash
npx vercel          # first deploy — follow prompts
npx vercel --prod   # promote to production
```

The serverless function region is pinned to Mumbai (`bom1`) in `vercel.json`.

## Documentation & Assets

- [`DESIGN.md`](./DESIGN.md) — Visual identity, motion design system, typography, and component specifications.
- [`screenshots/`](./screenshots/) — Visual proof across mobile (390px), tablet (768px), and desktop (1440px) in dark & light themes.

## Troubleshooting

| Problem | File to check |
|---|---|
| Login stops working | `api/attendance.js` → `fetchAttendance()` — check `txtId2`/`txtPwd2` field names |
| Attendance table not parsing | `api/attendance.js` → `parseAttendanceHtml()` — all Cheerio selectors are isolated here |
| Portal AJAX URL changed | `api/attendance.js` → `AJAX_URL` constant |
| AES key updated by portal | `api/attendance.js` → `AES_KEY` constant |

## Security & Privacy Rules

- Credentials travel only in the POST body over HTTPS; never in URLs, logs, or storage.
- Passwords are held in memory for a single request only and are immediately discarded.
- Portal sessions are logged out at the end of each request.
- In-memory rate limiting per IP and Student ID guards against brute-force attacks.
