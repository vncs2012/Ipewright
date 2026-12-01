import http from 'node:http';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('../packages/playwright-core');

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const total = samples.reduce((a, b) => a + b, 0);
  return {
    count: samples.length,
    totalMs: Number(total.toFixed(2)),
    meanMs: Number((total / samples.length).toFixed(2)),
    p50Ms: Number(percentile(sorted, 50).toFixed(2)),
    p95Ms: Number(percentile(sorted, 95).toFixed(2)),
    minMs: Number(sorted[0].toFixed(2)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

function rssMb() {
  return Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
}

function buildLargeDomHtml(nodeCount = 5000) {
  const parts = ['<!doctype html><html><body><main>'];
  for (let i = 0; i < nodeCount; i++) {
    const hidden = i % 5 === 1 ? ' style="display:none"' : '';
    const ariaHidden = i % 7 === 0 ? ' aria-hidden="true"' : '';
    if (i % 10 === 0) {
      parts.push(`<div class="row"${hidden}${ariaHidden}><button data-id="${i}">Action ${i}</button><span>Item ${i}</span></div>`);
    } else {
      parts.push(`<div class="item"${hidden}${ariaHidden}><span>Row ${i} text</span><a href="#${i}">Link ${i}</a></div>`);
    }
  }
  parts.push('<button id="target-btn">Target Action Final</button></main></body></html>');
  return parts.join('');
}

function startServer() {
  const largeHtml = buildLargeDomHtml(5000);
  const server = http.createServer((req, res) => {
    if (req.url === '/app') {
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Set-Cookie': 'session_cookie=leaked_value; Path=/',
      });
      res.end(`<!doctype html><html><body>
        <h1>App</h1>
        <script>
          localStorage.setItem('bench_key', 'leaked_ls');
          sessionStorage.setItem('bench_ss', 'leaked_ss');
        </script>
      </body></html>`);
      return;
    }
    if (req.url === '/check') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><html><body><h1>Check</h1></body></html>');
      return;
    }
    if (req.url === '/large-dom') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(largeHtml);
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

async function benchFreshContexts(browser, baseUrl, iterations) {
  const samples = [];
  const rssStart = rssMb();
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${baseUrl}/app`, { waitUntil: 'domcontentloaded' });
    await context.close();
    samples.push(performance.now() - t0);
  }
  return {
    ...summarize(samples),
    rssStartMb: rssStart,
    rssEndMb: rssMb(),
  };
}

async function benchReusedContexts(browser, baseUrl, iterations) {
  const samples = [];
  const rssStart = rssMb();
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const context = await browser._newContextForReuse();
    let [page] = context.pages();
    if (!page)
      page = await context.newPage();
    await page.goto(`${baseUrl}/app`, { waitUntil: 'domcontentloaded' });
    await browser._disconnectFromReusedContext('Benchmark iteration ended');
    samples.push(performance.now() - t0);
  }
  return {
    ...summarize(samples),
    rssStartMb: rssStart,
    rssEndMb: rssMb(),
  };
}

async function checkReuseLeaks(browser, baseUrl) {
  // Run 1: write cookie, localStorage, sessionStorage, add init script, grant permission
  const ctx1 = await browser._newContextForReuse();
  let [page1] = ctx1.pages();
  if (!page1)
    page1 = await ctx1.newPage();
  await ctx1.grantPermissions(['geolocation'], { origin: baseUrl });
  await ctx1.addInitScript(() => { window.__leakedInitScript = true; });
  await page1.goto(`${baseUrl}/app`, { waitUntil: 'domcontentloaded' });
  await browser._disconnectFromReusedContext('Leak test run 1');

  // Run 2: reuse context and inspect what leaked
  const ctx2 = await browser._newContextForReuse();
  let [page2] = ctx2.pages();
  if (!page2)
    page2 = await ctx2.newPage();
  await page2.goto(`${baseUrl}/check`, { waitUntil: 'domcontentloaded' });
  const leaks = await page2.evaluate(async () => {
    let geoState = 'unknown';
    try {
      const perm = await navigator.permissions.query({ name: 'geolocation' });
      geoState = perm.state;
    } catch {}
    return {
      cookie: document.cookie,
      localStorage: localStorage.getItem('bench_key'),
      sessionStorage: sessionStorage.getItem('bench_ss'),
      initScriptLeaked: Boolean(window.__leakedInitScript),
      geolocationPermission: geoState,
    };
  });
  await browser._disconnectFromReusedContext('Leak test run 2');
  return leaks;
}

async function benchLargeDomLocators(browser, baseUrl, iterations) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${baseUrl}/large-dom`, { waitUntil: 'domcontentloaded' });

  const findSamples = [];
  const countSamples = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await page.getByRole('button', { name: 'Target Action Final' }).waitFor({ state: 'visible' });
    findSamples.push(performance.now() - t0);

    const t1 = performance.now();
    const count = await page.getByRole('button').count();
    if (count < 100)
      throw new Error(`Unexpected button count: ${count}`);
    countSamples.push(performance.now() - t1);
  }
  await context.close();
  return {
    getByRoleNamed: summarize(findSamples),
    getByRoleCount: summarize(countSamples),
  };
}

async function main() {
  const iterations = Number(process.env.BENCH_ITERATIONS || 50);
  const { server, baseUrl } = await startServer();

  const tLaunch0 = performance.now();
  const browser = await chromium.launch({ headless: true });
  const browserLaunchMs = Number((performance.now() - tLaunch0).toFixed(2));

  try {
    const freshContexts = await benchFreshContexts(browser, baseUrl, iterations);
    const reusedContexts = await benchReusedContexts(browser, baseUrl, iterations);
    const reuseLeaks = await checkReuseLeaks(browser, baseUrl);
    const largeDomLocators = await benchLargeDomLocators(browser, baseUrl, 20);

    const report = {
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      browserVersion: browser.version(),
      browserLaunchMs,
      iterations,
      freshContexts,
      reusedContexts,
      reuseLeaks,
      largeDomLocators,
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
