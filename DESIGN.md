# Design Brief: Attendance Tracker (Vignan IT)
*Visual Identity, Motion Architecture, and UX Specification*

---

## 1. Visual Direction & Identity

- **Theme Philosophy**: Dark-first, high-density, product-grade precision. Rather than a generic "purple-blue AI gradient" or flat bootstrap card layout, the interface uses deep obsidian glass surfaces (`#080C14` / `#0D1424`), 1px translucent hairline borders (`rgba(255, 255, 255, 0.08)`), and subtle ambient depth.
- **Vivid Accent Choice**: **Electric Cyber-Emerald (`#00F298` / `#05DF72`)**
  - *Justification*: In collegiate attendance tracking, green represents academic standing, safety, and progress above mandatory thresholds. An electric emerald against pitch obsidian provides high-contrast vibrancy, signals achievement, and feels technical rather than corporate or casual.
- **Accessible Status Colors**:
  - **Safe (>= 75%)**: Cyber Emerald (`#00F298` dark / `#059669` light) — student is safely clear of detention rules.
  - **Borderline (65% – 74.9%)**: Warm Amber (`#F59E0B` dark / `#D97706` light) — warning zone, actionable danger.
  - **Critical (< 65%)**: Vivid Crimson (`#FF4B55` dark / `#DC2626` light) — urgent attendance alert.
- **Threshold Constants**:
  - `SAFE_THRESHOLD = 75.0`
  - `WARNING_THRESHOLD = 65.0`
- **Dual Themes**: System preference by default with an instant, smooth manual toggle (Dark / Light) persisted in `localStorage`. Light mode utilizes crisp snow-slate surfaces (`#F8FAFC`, `#FFFFFF`, `#E2E8F0`) with rich dark contrast text (`#0F172A`).

---

## 2. Typography & Scale

- **Display & Headings**: `Space Grotesk` (with system geometric fallback `system-ui, -apple-system, sans-serif`) for headers, percentage meters, and big numbers.
- **Body & Controls**: `Plus Jakarta Sans` / Inter for micro-labels, metrics, and readable data rows.
- **Tabular Figures**: `font-variant-numeric: tabular-nums; font-feature-settings: "tnum"` strictly enforced on all counts, percentages, and live what-if sliders to eliminate jitter during animation.
- **Type Scale & 8px Spacing Grid**:
  - Hero display: `44px` / `1.1` (Bold 700)
  - Section titles: `20px` / `1.3` (Semi-bold 600)
  - Body & labels: `14px` / `1.4` (Medium 500)
  - Microcopy / tags: `12px` / `1.3` (Semi-bold 600)
  - Spacing steps: `4px`, `8px`, `12px`, `16px`, `24px`, `32px`, `48px`.

---

## 3. Motion System & Physics

- **Timing Tokens**:
  - Micro-interactions: `140ms` (press, hover, toggle)
  - State morphing: `260ms`
  - Entrance animations: `500ms – 650ms`
  - Easing curve: `cubic-bezier(0.22, 1, 0.36, 1)` (snappy spring deceleration)
  - Stagger delay: `40ms – 55ms` per subject item
- **Hardware Acceleration**: Only `transform` and `opacity` are transitioned to preserve 60/120 FPS on mobile.
- **Accessibility**: `@media (prefers-reduced-motion: reduce)` completely disables layout morphs, transforms, and number counting, falling back to instant zero-duration transitions.
- **Signature Choreography**:
  1. *Form Entrance*: Staggered slide-up of badge, title, inputs, and button.
  2. *Submit Feedback*: Button scale-down `scale(0.98)`, label fades to spinner, morphs into skeleton state.
  3. *Skeleton Shimmer*: Exact contour of the final dashboard (ring meter + stats row + subject cards) with an iridescent sweeping gradient.
  4. *Error Shake*: 4-point horizontal recoil (`±6px`) with crimson pulse and inline toast.
  5. *Hero Radial Meter*: SVG circle dynamically recalculates `stroke-dashoffset` from 0 to target value while the central number counts up with easing.
  6. *Subject Accordion*: Fluid expansion revealing the interactive **What-If Attendance Simulator**.

---

## 4. Key Component Architecture

1. **Header / Identity Bar**:
   - Live network status & college branding ("Vignan IT • JNTUK").
   - Time-aware dynamic greeting ("Good evening, Bhomic").
   - Quick Actions: Theme switcher, "Remember Me" status, and Logout/Clear Data.
2. **Radial Overall Meter**:
   - Circular SVG gauge with animated glow matching the status tier.
   - Attended vs Total breakdown, classes buffer ("Can skip 2" or "Need 4").
3. **Filter & Sort Toolbar**:
   - Status chips: `All`, `Critical (<65%)`, `Warning (65-75%)`, `Safe (≥75%)`.
   - Sort dropdown: `Lowest Attendance First`, `Highest First`, `Name (A-Z)`, `Most Classes`.
   - Instant search input with clear trigger.
4. **Interactive Subject Cards**:
   - Subject code & clean name, held/attended pill, percentage bar with threshold marker at 75%.
   - Tap-to-expand **What-If Simulator**:
     - Interactive slider & stepper: "Simulate upcoming classes" (-5 to +15 classes).
     - Live projected percentage update with real-time math.
     - Presets: "Attend next 3", "Miss next 1", "Reset".
5. **Session & Persistence Controller**:
   - "Remember me on this device": Encrypts snapshot in client storage (ID + data payload). **Zero password storage**.
   - Offline & cached indicator: "Saved snapshot from 15m ago • [Sync Now]".
   - One-tap "Wipe local data" privacy control.
6. **Progressive Web App (PWA)**:
   - Web App Manifest with standalone display mode.
   - Service Worker caching app shell and static fonts/styles. **API responses never cached by SW**.
