#!/usr/bin/env node
/* 用 Chrome/CDP 打开 hotspot.html，校验 JS 异常/横向溢出/关键字段并输出全页 PNG。
 * 用法: node render_hotspot.cjs <hotspot.html> <out.png> [--width 1600]
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('未找到 Chrome/Edge，请设置 CHROME_PATH');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getFreePort() {
  const net = require('net');
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener(
        'error',
        (e) => reject(new Error('WebSocket 连接失败: ' + (e.message || e.error || 'unknown'))),
        { once: true },
      );
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        const arr = this.listeners.get(msg.method) || [];
        for (const fn of arr.slice()) fn(msg.params || {});
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  async send(method, params = {}) {
    await this.opened;
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 20000);
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function main() {
  const args = process.argv.slice(2);
  const positional = [];
  let width = 1600;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--width') width = parseInt(args[++i], 10);
    else positional.push(args[i]);
  }
  const [htmlPath, pngPath] = positional;
  if (!htmlPath || !pngPath) {
    console.error('用法: node render_hotspot.cjs <hotspot.html> <out.png> [--width 1600]');
    process.exit(2);
  }
  const absHtml = path.resolve(htmlPath);
  const absPng = path.resolve(pngPath);
  if (!fs.existsSync(absHtml)) throw new Error('HTML 不存在: ' + absHtml);
  fs.mkdirSync(path.dirname(absPng), { recursive: true });
  const chrome = findChrome();
  const port = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blessing-hotspot-'));
  const chromeArgs = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-allow-origins=*',
    '--disable-extensions',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},1200`,
    'about:blank',
  ];
  const proc = spawn(chrome, chromeArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => {
    if (stderr.length < 20000) stderr += d.toString();
  });

  let cdp = null;
  try {
    let target = null;
    for (let i = 0; i < 80; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        const list = await res.json();
        target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (target) break;
      } catch {}
      await sleep(250);
    }
    if (!target) throw new Error('Chrome DevTools 端口未就绪: ' + stderr.slice(-800));

    cdp = new CDP(target.webSocketDebuggerUrl);
    const errors = [];
    cdp.on('Runtime.exceptionThrown', (p) => {
      const d = p.exceptionDetails || {};
      const desc =
        (d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception';
      errors.push('Runtime: ' + desc);
    });
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error')
        errors.push(
          'console.error: ' + (p.args || []).map((a) => a.value ?? a.description ?? '').join(' '),
        );
    });
    cdp.on('Log.entryAdded', (p) => {
      const e = p.entry || {};
      if (e.level === 'error') errors.push('Log: ' + (e.text || '') + (e.url ? ' @ ' + e.url : ''));
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 1200,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const loaded = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('页面加载超时')), 20000);
      cdp.on('Page.loadEventFired', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    await cdp.send('Page.navigate', { url: pathToFileURL(absHtml).href });
    await loaded;
    await sleep(800);

    const metricsExpr = `(() => {
      const de = document.documentElement;
      const overflow = [];
      for (const el of document.querySelectorAll('body *')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1)) {
          overflow.push((el.tagName || '') + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.split(/\\s+/).slice(0, 2).join('.') : ''));
        }
      }
      const txt = id => { const el = document.getElementById(id); return el ? el.innerText.trim() : null; };
      const rect = id => { const el = document.getElementById(id); if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; };
      const evCard = document.getElementById('eventCard');
      const evHidden = !evCard || evCard.hidden || getComputedStyle(evCard).display === 'none';
      const svg = document.querySelector('#evSvg svg');
      const unfilled = [];
      ['kindEyebrow','mapTitle','heroName','heroUid','heroServer','heroCity','heroProto','heroGifts','kpiGiftsLabel','kpiGifts','kpiGiftsSub','kpiCoords','kpiCoordsSub','kpiPeak','kpiPeakSub','kpiNear','kpiNearSub','kpiCrop','kpiCropSub','mapSub','timeProto','footNote','footSrc'].forEach(id => {
        const v = txt(id);
        if (v === null || v === '' || v === '—') unfilled.push(id);
      });
      return {
        innerWidth: window.innerWidth,
        scrollWidth: de.scrollWidth,
        scrollHeight: de.scrollHeight,
        overflow: overflow.slice(0, 10),
        unfilled,
        title: document.title,
        eventCardHidden: evHidden,
        evChips: document.querySelectorAll('#evKeySelfChips .ev-chip').length,
        catChips: document.querySelectorAll('#evCatChips .ev-chip').length,
        selfMarkers: document.querySelectorAll('#evKeySelfChips .ev-chip.self').length,
        svgPresent: !!svg,
        svgW: svg ? Math.round(svg.getBoundingClientRect().width) : 0,
        svgH: svg ? Math.round(svg.getBoundingClientRect().height) : 0,
        evCardRect: rect('eventCard'),
        footRect: rect('footNote'),
        kindEyebrow: txt('kindEyebrow'),
        mapTitle: txt('mapTitle'),
        heroName: txt('heroName'),
        heroProto: txt('heroProto'),
        heroGifts: txt('heroGifts'),
        kpiGifts: txt('kpiGifts'),
        kpiCrop: txt('kpiCrop'),
        timePill: txt('timePill'),
        evKeyTotal: txt('evKeyTotal'),
        evCatTotal: txt('evCatTotal'),
        evCardHidden: evHidden
      };
    })()`;
    const evalRes = await cdp.send('Runtime.evaluate', {
      expression: metricsExpr,
      returnByValue: true,
    });
    if (evalRes.exceptionDetails)
      throw new Error('页面评估失败: ' + JSON.stringify(evalRes.exceptionDetails));
    const metrics = evalRes.result.value;

    const scrollHeight = Math.max(metrics.scrollHeight, 600);
    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height: scrollHeight, scale: 1 },
    });
    fs.writeFileSync(absPng, Buffer.from(shot.data, 'base64'));

    const result = {
      html: absHtml,
      png: absPng,
      width,
      height: scrollHeight,
      metrics,
      errors,
      ok:
        errors.length === 0 &&
        metrics.unfilled.length === 0 &&
        metrics.overflow.length === 0 &&
        metrics.scrollWidth <= metrics.innerWidth + 1,
    };
    console.log(JSON.stringify(result, null, 1));
    if (!result.ok) process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    try {
      proc.kill();
    } catch {}
    await sleep(200);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error('[render_hotspot] ' + ((err && err.stack) || err));
  process.exit(1);
});
