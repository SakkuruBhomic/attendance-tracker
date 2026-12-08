# Attendance Tracker — VIIT & NSRIT

A student attendance application, live daily period tracker (7 periods for 23/24/25 batches and 8 periods for 26 batches), and what-if class planner for students of VIIT ([webprosindia.com/vignanit](https://webprosindia.com/vignanit/)).

**Created by Sakkuru Bhomic**

## NSRIT

Ten-character roll numbers with `NU` in positions 3 and 4 automatically route to NSRIT Student Login. The tracker first tries the default student password (`webcap`) automatically; if the portal rejects it, it prompts the student for their personal NSRIT password. It loads overall and subject attendance from `StudentProfile.aspx`, daily marks from `studentacadamicregister.aspx`, weekly 7-period timetable slots from `TimeTableReport.aspx`, and semester dates from `AcademicCalenderReport.aspx` in parallel so the dashboard, 7-period live card, End-of-Day Planner (`7/day`), and `P1–P7` Daywise Register match the VIIT experience. Lookups use isolated portal sessions with short-lived per-credential server caching (2 min) and optional local browser snapshots. [NSRIT student portal](https://www.webprosindia.com/nsrit/Default.aspx)

## VIIT

1. Student enters only their **Roll Number** (e.g. `26L31A05DJ` or `25L31A0501`) — no password entry needed on the client.
2. The backend (`api/attendance.js`) maintains a shared, persistent portal session with automatic expiry recovery and short-lived per-roll caching.
3. It fetches both subject-wise performance (`ShowPerformance`) and day-wise attendance (`StudentDaywiseAttendance`) in parallel, supporting all student years (`23`, `24`, `25` with 7 periods/day; `26` with 8 periods/day).
4. The frontend displays overall percentage, skip budget (`days + periods` based on a **7-class** or **8-class** day), live `P1`–`P7` / `P1`–`P8` today status, an interactive End-of-Day Planner, and subject-wise What-If simulation.

## Key Features

- **Instant Roll-Number Lookup**: Reuses a single server session across student lookups with in-flight request deduplication and 2-minute caching.
- **All-Years Period Support (`P1`–`P7` & `P1`–`P8`)**: Automatically uses 7 periods/day for roll numbers starting with `23`, `24`, `25` and 8 periods/day for `26`, showing Present (`P`), Absent (`A`), and Unmarked (`—`) slots separately plus a full Daywise Register tab.
- **End-of-Day Planner & Today Bunk Simulator**: Toggle periods `1`–`7` or `1`–`8` today, mark Leave/Holiday dates on the calendar, or click/swipe days in the End-of-Day projection list (7 or 8 classes per working day).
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
