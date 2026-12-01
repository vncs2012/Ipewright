import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('../packages/playwright-core');

function rssMb() {
  return Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
}

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url === '/mutate') {
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Set-Cookie': 'stress_cookie=dirty; Path=/',
      });
      res.end(`<!doctype html><html><body>
        <button id="btn">Click</button>
        <script>
          localStorage.setItem('stress_ls', 'dirty');
          sessionStorage.setItem('stress_ss', 'dirty');
          indexedDB.open('stress_db', 1);
        </script>
      </body></html>`);
      return;
    }
    if (req.url === '/clean') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><html><body><button id="btn">Click</button></body></html>');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function benchSmartStability(baseUrl, enabled) {
  process.env.IPEWRIGHT_SMART_STABILITY = enabled ? '1' : '0';
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${baseUrl}/clean`, { waitUntil: 'domcontentloaded' });
    const t0 = performance.now();
    for (let i = 0; i < 30; i++)
      await page.locator('#btn').click();
    const totalMs = Number((performance.now() - t0).toFixed(2));
    await ctx.close();
    return { smartStability: enabled, clicks: 30, totalMs, meanMs: Number((totalMs / 30).toFixed(2)) };
  } finally {
    await browser.close();
  }
}

async function main() {
  const { server, baseUrl } = await startServer();
  process.env.IPEWRIGHT_AUDIT_LEAKS = 'strict';
  process.env.IPEWRIGHT_CONTEXT_MAX_REUSES = '25';
  process.env.IPEWRIGHT_CONTEXT_POOL_SIZE = '1';

  const browser = await chromium.launch({ headless: true });
  const rssTimeline = [{ iter: 0, rssMb: rssMb() }];
  let leakCount = 0;
  let taintedRuns = 0;

  const t0 = performance.now();
  try {
    for (let i = 1; i <= 200; i++) {
      const ctx = await browser._newContextForReuse();
      let [page] = ctx.pages();
      if (!page)
        page = await ctx.newPage();

      // Verify clean slate BEFORE mutating
      await page.goto(`${baseUrl}/clean`, { waitUntil: 'domcontentloaded' });
      const state = await page.evaluate(async () => {
        let geo = 'prompt';
        try { geo = (await navigator.permissions.query({ name: 'geolocation' })).state; } catch {}
        const dbs = indexedDB.databases ? await indexedDB.databases() : [];
        return {
          cookie: document.cookie,
          ls: localStorage.getItem('stress_ls'),
          ss: sessionStorage.getItem('stress_ss'),
          init: Boolean(window.__stressInit),
          geo,
          dbCount: dbs.length,
        };
      });

      if (state.cookie || state.ls || state.ss || state.init || state.geo !== 'prompt' || state.dbCount > 0) {
        leakCount++;
        throw new Error(`Leak detected at iteration ${i}: ${JSON.stringify(state)}`);
      }

      // Mutate storage/cookies/IDB
      await page.goto(`${baseUrl}/mutate`, { waitUntil: 'domcontentloaded' });

      // Periodically taint the context with hard-to-reset settings
      if (i % 15 === 0) {
        taintedRuns++;
        const mode = (i / 15) % 4;
        if (mode === 1) await ctx.grantPermissions(['geolocation'], { origin: baseUrl });
        else if (mode === 2) await ctx.addInitScript(() => { window.__stressInit = true; });
        else if (mode === 3) await ctx.setExtraHTTPHeaders({ 'x-stress': '1' });
        else await ctx.setOffline(true);
      }

      await browser._disconnectFromReusedContext(`Stress iter ${i}`);
      if (i % 50 === 0)
        rssTimeline.push({ iter: i, rssMb: rssMb() });
    }
    const totalMs = Number((performance.now() - t0).toFixed(2));
    await browser.close();

    const smartOff = await benchSmartStability(baseUrl, false);
    const smartOn = await benchSmartStability(baseUrl, true);

    console.log(JSON.stringify({
      iterations: 200,
      taintedRuns,
      leakCount,
      strictAuditPassed: true,
      totalMs,
      meanMsPerTest: Number((totalMs / 200).toFixed(2)),
      rssTimeline,
      smartStabilityComparison: { smartOff, smartOn },
    }, null, 2));
  } finally {
    server.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
