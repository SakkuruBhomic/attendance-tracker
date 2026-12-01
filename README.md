# Attendance Tracker — Vignan IT

A student attendance application, 8-period live daily tracker, and what-if class planner for students of Vignan Institute of Technology & Science ([webprosindia.com/vignanit](https://webprosindia.com/vignanit/)).

**Created by Sakkuru Bhomic**

## How it works

1. Student enters only their **Roll Number** (e.g. `26L31A05DJ`) — no password entry needed on the client.
2. The backend (`api/attendance.js`) maintains a shared, persistent portal session with automatic expiry recovery and short-lived per-roll caching.
3. It fetches both subject-wise performance (`ShowPerformance`) and 8-period day-wise attendance (`StudentDaywiseAttendance`) in parallel.
4. The frontend displays overall percentage, skip budget (`days + periods` on an **8-class day**), live `P1`–`P8` today status, an interactive 8-period End-of-Day Planner, and subject-wise What-If simulation.

## Key Features

- **Instant Roll-Number Lookup**: Reuses a single server session across student lookups with in-flight request deduplication and 2-minute caching.
- **8-Period Live Daily Attendance (`P1`–`P8`)**: Shows Present (`P`), Absent (`A`), and Unmarked (`—`) slots separately for all 8 periods, plus a full Daywise Register tab.
- **8-Class End-of-Day Planner & Today Bunk Simulator**: Toggle periods `1`–`8` today, mark Leave/Holiday dates on the calendar, or click/swipe days in the End-of-Day projection list (8 classes per working day).
- **Subject Breakdown & What-If Simulator**: Filter (`Critical <65%`, `Borderline 65–75%`, `Safe ≥75%`), search, sort, and simulate upcoming classes per subject.
- **Dark-First Dual Theme & Installable PWA**: Instant Dark/Light theme switcher and static shell caching (`api/*` responses are strictly network-only).

## Local Development

```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables
cp .env.example .env.local
# Fill WEBPROS_EMP_ID and WEBPROS_EMP_PASSWORD in .env.local (git-ignored)

# 3. Start the dev server
npm run dev          # → http://localhost:8080

# 4. Run the API integration test (in another terminal)
npm run test:api

# 5. Capture UI verification screenshots (optional)
node scripts/capture-all-screenshots.mjs
```

## Deploy to Vercel

Set `WEBPROS_EMP_ID` and `WEBPROS_EMP_PASSWORD` in your Vercel project environment variables, then deploy:

```bash
npx vercel          # first deploy
npx vercel --prod   # promote to production
```

The serverless function region is pinned to Mumbai (`bom1`) in `vercel.json`.
