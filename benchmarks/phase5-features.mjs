import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('../packages/playwright-core');

function startServer() {
  // ~500 KB synthetic JS bundle simulating a SPA bundle
  const bigBundle = `window.__bundleLoaded = true; const __data = "${'x'.repeat(500_000)}";`;
  const server = http.createServer((req, res) => {
    if (req.url === '/bundle.js') {
      res.writeHead(200, {
        'Content-Type': 'application/javascript',
        'Cache-Control': 'public, max-age=3600',
      });
      res.end(bigBundle);
      return;
    }
    if (req.url === '/spa') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><html><head><script src="/bundle.js"></script></head><body><h1>SPA</h1></body></html>');
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function benchReactiveWait(browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const overshoots = [];
  for (let i = 0; i < 10; i++) {
    await page.setContent('<div id="root"></div>');
    // Inject target at t = 290ms (right after Playwright's 20+50+100+100=270ms checks,
    // inside the 500ms backoff window where stock Playwright sleeps until ~770ms!)
    const t0 = performance.now();
    await page.evaluate(() => {
      setTimeout(() => {
        const el = document.createElement('button');
        el.id = 'late-btn';
        el.textContent = 'Ready';
        document.getElementById('root').appendChild(el);
      }, 290);
    });
    await page.locator('#late-btn').waitFor({ state: 'visible' });
    const elapsed = performance.now() - t0;
    overshoots.push(Number((elapsed - 290).toFixed(2)));
  }
  await ctx.close();
  const meanOvershoot = overshoots.reduce((a, b) => a + b, 0) / overshoots.length;
  return {
    runs: overshoots.length,
    meanOvershootMs: Number(meanOvershoot.toFixed(2)),
    minOvershootMs: Math.min(...overshoots),
    maxOvershootMs: Math.max(...overshoots),
  };
}

async function benchHttpCache(baseUrl, keepHttpCache) {
  process.env.IPEWRIGHT_KEEP_HTTP_CACHE = keepHttpCache ? '1' : '0';
  const browser = await chromium.launch({ headless: true });
  const samples = [];
  try {
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      const ctx = await browser._newContextForReuse();
      let [page] = ctx.pages();
      if (!page) page = await ctx.newPage();
      await page.goto(`${baseUrl}/spa`, { waitUntil: 'load' });
      await browser._disconnectFromReusedContext('done');
      samples.push(performance.now() - t0);
    }
  } finally {
    await browser.close();
  }
  const total = samples.reduce((a, b) => a + b, 0);
  return {
    keepHttpCache,
    iterations: samples.length,
    totalMs: Number(total.toFixed(2)),
    meanMs: Number((total / samples.length).toFixed(2)),
  };
}

async function main() {
  const { server, baseUrl } = await startServer();
  const browser = await chromium.launch({ headless: true });
  try {
    const reactiveWait = await benchReactiveWait(browser);
    await browser.close();
    const httpCacheCleared = await benchHttpCache(baseUrl, false);
    const httpCacheKept = await benchHttpCache(baseUrl, true);
    console.log(JSON.stringify({ reactiveWait, httpCacheCleared, httpCacheKept }, null, 2));
  } finally {
    server.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
