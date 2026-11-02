// 验证「同源内嵌」这条路通不通：不启动 DSH，直接调用插件挂上去的两个 handler。
// 只用假的 req/res，不碰真实服务。
import { Readable } from 'node:stream'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

const routes = []

const ctx = {
  get(name) {
    if (name !== 'webServer') return undefined
    return {
      register(def) { routes.push(def); return () => {} },
    }
  },
}

const mod = await import(pathToFileURL(path.join(ROOT, 'index.js')).href)
mod.apply(ctx)

await new Promise((r) => setTimeout(r, 400))

const staticRoute = routes.find((r) => r.path === '/memory-starsea')
const apiRoute = routes.find((r) => r.path === '/memory-starsea/api')

const ok = (m) => console.log('  ✓ ' + m)
const bad = (m) => { console.log('  ✗ ' + m); process.exitCode = 1 }

if (staticRoute) ok('挂上了静态路由 /memory-starsea')
else bad('没有静态路由')

if (apiRoute) ok('挂上了代理路由 /memory-starsea/api')
else bad('没有代理路由')

/** 假的 res：把状态码和内容收集起来 */
function fakeRes() {
  const chunks = []
  const res = {
    statusCode: 0,
    headers: {},
    writeHead(code, headers) { this.statusCode = code; this.headers = headers || {}; return this },
    write(c) { chunks.push(Buffer.from(c)); return true },
    end(c) { if (c) chunks.push(Buffer.from(c)); this.finished = true },
    get body() { return Buffer.concat(chunks).toString('utf8') },
  }
  return res
}

if (staticRoute) {
  const res = fakeRes()
  staticRoute.handler({ url: '/memory-starsea/', method: 'GET' }, res)
  await new Promise((r) => setTimeout(r, 300))
  if (res.statusCode === 200 && /记忆星海|记忆海/.test(res.body)) ok('静态页面能取到（' + res.body.length + ' 字节）')
  else bad('静态页面异常：' + res.statusCode + ' / ' + res.body.slice(0, 80))
}

if (apiRoute) {
  const res = fakeRes()
  const req = Readable.from([])
  req.url = '/memory-starsea/api/health'
  req.method = 'GET'
  req.headers = {}
  apiRoute.handler(req, res)
  await new Promise((r) => setTimeout(r, 800))
  if (res.statusCode === 200) ok('代理转发成功：' + res.body.slice(0, 40))
  else bad('代理失败：' + res.statusCode + ' / ' + res.body.slice(0, 80))
}

console.log(process.exitCode ? '\n✗ 有问题' : '\n✓ 同源内嵌链路可用')
