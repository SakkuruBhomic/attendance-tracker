import puppeteer from 'puppeteer-core';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';

const outDir = resolve('screenshots');
mkdirSync(outDir, { recursive: true });

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browserPath = existsSync(edgePath) ? edgePath : chromePath;

console.log('Using browser at:', browserPath);

// Realistic collegiate data payload including Safe, Warning (65-74%), and Critical (<65%) tiers
const sampleData = {
  studentName: "SAKKURU BHOMIC",
  overall: {
    attended: 39,
    total: 45,
    percentage: 86.7
  },
  subjects: [
    { name: "Linear Algebra & Calculus (LAC)", attended: 18, total: 20, percentage: 90.0 },
    { name: "Advanced Chemistry (Adv.Ch)", attended: 14, total: 19, percentage: 73.7 },
    { name: "Design & Analysis of Algorithms", attended: 12, total: 21, percentage: 57.1 },
    { name: "Computer Programming (CP)", attended: 16, total: 18, percentage: 88.9 },
    { name: "AI Tools & Applications", attended: 9, total: 10, percentage: 90.0 },
    { name: "Digital Logic Design (DLD)", attended: 11, total: 15, percentage: 73.3 },
    { name: "Makers Lab & Fabrication", attended: 10, total: 10, percentage: 100.0 },
    { name: "Environmental Studies (ES)", attended: 7, total: 12, percentage: 58.3 },
    { name: "Electronics & Tech Circuit Lab", attended: 8, total: 8, percentage: 100.0 }
  ],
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

  // 1. Success State & What-If Planner across viewports & themes
  for (const vp of viewports) {
    for (const theme of themes) {
      const page = await browser.newPage();
      await page.setViewport({ width: vp.width, height: vp.height });
      await page.goto('http://localhost:8080/', { waitUntil: 'networkidle0' });

      // Render dashboard directly using app's client controller
      await page.evaluate((data, t) => {
        window.setTheme(t, true);
        window.showDashboard(data, false);
      }, sampleData, theme);

      await new Promise(r => setTimeout(r, 900)); // wait for ring meter & progress bars animation

      // Save Success State
      const fileSuccess = join(outDir, `${vp.name}_${theme}_3_success.png`);
      await page.screenshot({ path: fileSuccess, fullPage: false });
      console.log('Saved:', fileSuccess);

      // Expand subject 1 (Advanced Chemistry: Warning tier) with What-If Simulator active
      await page.evaluate(() => {
        window.toggleSubjectAccordion(1);
        window.adjustSimulator(1, 2); // simulate attending 2 more classes
      });
      await new Promise(r => setTimeout(r, 400));

      const fileWhatIf = join(outDir, `${vp.name}_${theme}_4_whatif_expanded.png`);
      await page.screenshot({ path: fileWhatIf, fullPage: false });
      console.log('Saved:', fileWhatIf);

      await page.close();
    }
  }

  // 2. Ring Animation Frame Sequence (Recorded in 4 sequential frames across the 850ms transition)
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 768, height: 800 });
    await page.goto('http://localhost:8080/', { waitUntil: 'networkidle0' });
    
    const frameDir = join(outDir, 'animation_sequence');
    mkdirSync(frameDir, { recursive: true });

    await page.evaluate((data) => {
      window.setTheme('dark', false);
      window.showDashboard(data, false);
    }, sampleData);

    // Capture 4 animation intervals
    for (let f = 1; f <= 4; f++) {
      const fPath = join(frameDir, `frame_${f}.png`);
      await page.screenshot({ path: fPath, clip: { x: 30, y: 80, width: 340, height: 440 } });
      await new Promise(r => setTimeout(r, 180));
    }
    console.log('Saved animation frame sequence in:', frameDir);
    await page.close();
  }

  // 3. Reduced Motion Emulation Check
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 768, height: 800 });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.goto('http://localhost:8080/', { waitUntil: 'networkidle0' });
    await page.evaluate((data) => {
      window.setTheme('dark', false);
      window.showDashboard(data, false);
    }, sampleData);
    await new Promise(r => setTimeout(r, 80));
    const fileReduced = join(outDir, 'reduced_motion_success.png');
    await page.screenshot({ path: fileReduced, fullPage: false });
    console.log('Saved reduced motion test:', fileReduced);
    await page.close();
  }

  await browser.close();
  console.log('🎉 All remaining screenshots and verification steps completed successfully!');
}

run().catch(err => {
  console.error('Screenshot run failed:', err);
  process.exit(1);
});
