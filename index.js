/**
 * 记忆海 2.0 · 服务端插件
 * ---------------------------------------------------------------------------
 * 两件事：
 *   1. DSH 起来的时候把星海服务拉起来（如果没在跑）
 *   2. 往宿主自己的 webServer 上挂两条同源路由：
 *        /memory-starsea/      静态页面
 *        /memory-starsea/api/  反向代理到 127.0.0.1:7788
 *
 * 为什么非要同源：侧边栏面板要 iframe 内嵌这个页面，而宿主的不信任策略是
 * `default-src 'self'` —— 指向 127.0.0.1:7788 的 iframe 会被浏览器直接拦掉。
 * 挂到宿主自己的域下，iframe 和 fetch 就都合法了。
 *
 * 全部逻辑都在 try/catch 和延时里，绝不在启动路径上抛错。
 */
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const name = 'memory-starsea'
export const inject = []

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SERVER = path.join(HERE, 'starsea', 'server.mjs')
const WEB = path.join(HERE, 'starsea', 'web')
const PORT = 7788
const BASE = '/memory-starsea'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
}

function log(msg) {
  try { console.log('[memory-starsea] ' + msg) } catch { /* 忽略 */ }
}

// ------------------------------------------------------------------ 拉起服务

function health() {
  return new Promise((resolve) => {
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }
    try {
      const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/health', timeout: 700 }, (res) => {
        res.resume()
        finish(res.statusCode === 200)
      })
      req.on('error', () => finish(false))
      req.on('timeout', () => { req.destroy(); finish(false) })
    } catch {
      finish(false)
    }
  })
}

function launch() {
  try {
    if (!fs.existsSync(SERVER)) {
      log('包不完整，找不到 starsea/server.mjs')
      return false
    }
    const child = spawn(process.execPath, [SERVER], {
      cwd: path.dirname(SERVER),
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NO_OPEN: '1' },
    })
    child.on('error', (e) => log('起服务失败：' + (e && e.message)))
    child.unref()
    log('已拉起星海服务')
    return true
  } catch (e) {
    log('起服务抛错：' + (e && e.message))
    return false
  }
}

// ------------------------------------------------------------------ 同源路由

function sendText(res, code, text, type = 'text/plain; charset=utf-8') {
  try {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' })
    res.end(text)
  } catch { /* 忽略 */ }
}

/** 静态文件：/memory-starsea/xxx → starsea/web/xxx */
function serveStatic(req, res) {
  try {
    const url = new URL(req.url, 'http://127.0.0.1')
    let rel = url.pathname.slice(BASE.length) || '/'
    if (rel === '' || rel === '/') rel = '/index.html'
    const file = path.join(WEB, path.normalize(rel).replace(/^([/\\])+/, ''))
    if (!file.startsWith(WEB)) return sendText(res, 403, 'forbidden')
    fs.readFile(file, (err, buf) => {
      if (err) return sendText(res, 404, 'not found')
      try {
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        })
        res.end(buf)
      } catch { /* 忽略 */ }
    })
  } catch (e) {
    sendText(res, 500, String(e && e.message))
  }
}

/** 反向代理：/memory-starsea/api/xxx → 127.0.0.1:7788/api/xxx（SSE 直接透传） */
function proxy(req, res) {
  try {
    const target = req.url.replace(new RegExp('^' + BASE), '') || '/'
    const up = http.request(
      { host: '127.0.0.1', port: PORT, path: target, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${PORT}` } },
      (upRes) => {
        try {
          res.writeHead(upRes.statusCode || 502, upRes.headers)
          upRes.pipe(res)
        } catch { /* 忽略 */ }
      },
    )
    up.on('error', () => sendText(res, 502, 'starsea upstream not ready'))
    req.pipe(up)
  } catch (e) {
    sendText(res, 500, String(e && e.message))
  }
}

function mount(ctx, tries) {
  try {
    if (tries <= 0) return
    const ws = (() => { try { return ctx.get('webServer') } catch { return null } })()
    if (!ws || typeof ws.register !== 'function') {
      const t = setTimeout(() => mount(ctx, tries - 1), 1000)
      if (t.unref) t.unref()
      return
    }
    ws.register({ kind: 'prefix', path: BASE + '/api', handler: proxy })
    ws.register({ kind: 'prefix', path: BASE, handler: serveStatic })
    log('已挂载同源路由 ' + BASE)
  } catch (e) {
    log('挂路由失败：' + (e && e.message))
  }
}

export function apply(ctx) {
  try {
    const timer = setTimeout(async () => {
      try {
        if (!(await health())) launch()
      } catch { /* 静默 */ }
    }, 1500)
    if (timer && typeof timer.unref === 'function') timer.unref()

    mount(ctx, 30)
  } catch { /* 静默 */ }
}
