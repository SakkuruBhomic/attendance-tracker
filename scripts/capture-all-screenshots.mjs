import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';

const outDir = resolve('screenshots');
mkdirSync(outDir, { recursive: true });

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browserPath = existsSync(edgePath) ? edgePath : chromePath;

console.log('Using browser at:', browserPath);

const sampleData = {
  rollNo: "26L31A05DJ",
  studentName: "SAKKURU BHOMIC",
  course: "B.Tech",
  semester: "I Sem",
  branch: "Computer Science and Engineering",
  overall: {
    attended: 102,
    total: 103,
    percentage: 99.03
  },
  subjects: [
    { name: "LAC", attended: 16, total: 16, percentage: 100.0 },
    { name: "Adv.Ch", attended: 13, total: 13, percentage: 100.0 },
    { name: "CP", attended: 10, total: 11, percentage: 90.91 },
    { name: "DLD", attended: 12, total: 12, percentage: 100.0 },
    { name: "CTC", attended: 6, total: 6, percentage: 100.0 },
    { name: "MAKERS LAB", attended: 6, total: 6, percentage: 100.0 },
    { name: "ES", attended: 7, total: 7, percentage: 100.0 },
    { name: "AI TOOLS", attended: 6, total: 6, percentage: 100.0 }
  ],
  daywise: {
    semesterStart: "13/08/2026",
    semesterEnd: "09/01/2027",
    academicYear: "2026 - 2027",
    reportDate: "01/12/2026",
    periodsPerDay: 8,
    detectedPeriodsPerDay: 8,
    todayDate: "01/12/2026",
    hasTodayRecord: true,
    today: {
      slNo: 13,
      date: "01/12/2026",
      day: "Tue",
      periods: ["P", "P", "P", "P", "P", "P", "P", "-"],
      presentCount: 7,
      absentCount: 0,
      unmarkedCount: 1
    },
    latestDay: {
      slNo: 13,
      date: "01/12/2026",
      day: "Tue",
      periods: ["P", "P", "P", "P", "P", "P", "P", "-"],
      presentCount: 7,
      absentCount: 0,
      unmarkedCount: 1
    },
    recentDays: [
      { slNo: 13, date: "01/12/2026", day: "Tue", periods: ["P", "P", "P", "P", "P", "P", "P", "-"], presentCount: 7, absentCount: 0, unmarkedCount: 1 },
      { slNo: 12, date: "30/11/2026", day: "Mon", periods: ["P", "P", "P", "P", "P", "P", "P", "P"], presentCount: 8, absentCount: 0, unmarkedCount: 0 },
      { slNo: 7,  date: "24/11/2026", day: "Tue", periods: ["P", "A", "P", "P", "P", "P", "P", "P"], presentCount: 7, absentCount: 1, unmarkedCount: 0 }
    ]
  },
  cached: false,
  responseTimeMs: 420,
  fetchedAt: new Date().toISOString()
};

async function run() {
  const browser = await puppeteer.launch({
    executablePath: browserPath,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu']
  });

  const viewports = [
    { name: 'mobile_390', width: 390, height: 844 },
    { name: 'tablet_768', width: 768, height: 1024 },
    { name: 'desktop_1440', width: 1440, height: 900 }
  ];

  const themes = ['dark', 'light'];

  for (const vp of viewports) {
    for (const theme of themes) {
      const page = await browser.newPage();
      await page.setViewport({ width: vp.width, height: vp.height });
      await page.goto('http://localhost:8080/', { waitUntil: 'networkidle0' });

      await page.screenshot({ path: join(outDir, `${vp.name}_${theme}_1_first_load.png`), fullPage: false });

      await page.evaluate((data, t) => {
        window.setTheme(t, true);
        window.showDashboard(data, false);
      }, sampleData, theme);

      await new Promise(r => setTimeout(r, 900));
      await page.screenshot({ path: join(outDir, `${vp.name}_${theme}_3_success.png`), fullPage: false });

      await page.evaluate(() => {
        window.toggleSubjectAccordion(2);
        window.adjustSimulator(2, 2);
      });
      await new Promise(r => setTimeout(r, 350));
      await page.screenshot({ path: join(outDir, `${vp.name}_${theme}_4_whatif_expanded.png`), fullPage: false });

      await page.close();
    }
  }

  await browser.close();
  console.log('🎉 All screenshots captured successfully!');
}

run().catch(err => {
  console.error('Screenshot run failed:', err);
  process.exit(1);
});
