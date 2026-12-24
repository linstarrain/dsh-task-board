/* dsh-task-board：独立悬浮任务看板小窗 · 宿主半边
 * 数据：任务看板 JSON（默认 $DSH_HOME/task-board/board.json，可用 DSH_TASK_BOARD_FILE 覆盖；窗口与外部都读写它）
 * 窗口：本机回环 HTTP + Edge --app 独立窗口，不嵌在 DSH 侧栏/会话里
 * 窗口位置/大小/原组记忆：数据目录下的 state.json（只存窗口几何和置顶/收起状态）
 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, statSync,
  appendFileSync, unlinkSync,
} from 'node:fs'
import { dirname, join, basename } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const 插件目录 = dirname(dirname(fileURLToPath(import.meta.url)))
const 资源目录 = join(插件目录, 'assets')
const 小窗脚本 = join(资源目录, 'window-helper.ps1')
const 小窗页面 = join(资源目录, 'window.html')
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const 数据根 = process.env.DSH_TASK_BOARD_DIR || join(DSH_HOME, 'task-board')
const 看板路径 = process.env.DSH_TASK_BOARD_FILE || join(数据根, 'board.json')
const 标题 = 'DSH 任务看板'
const 默认窗宽 = 320
const 默认窗高 = 420
const 收起高度 = 88
const 标准组 = [
  { id: 'doing', title: '正在做' },
  { id: 'today', title: '这两天' },
  { id: 'later', title: '以后做' },
  { id: 'done', title: '已完成' },
]

function 记日志(文本) {
  try {
    mkdirSync(数据根, { recursive: true })
    const 文件 = join(数据根, 'debug.log')
    try { if (statSync(文件).size > 180 * 1024) writeFileSync(文件, '', 'utf8') } catch {}
    appendFileSync(文件, `[${new Date().toISOString()}] ${文本}\n`, 'utf8')
  } catch {}
}

let 配置 = {}
try { 配置 = JSON.parse(readFileSync(join(数据根, 'config.json'), 'utf8')) || {} } catch {}
const 首选端口 = Number(process.env.DSH_TASK_BOARD_PORT) || Number(配置.port) || 38472

const token = randomBytes(18).toString('hex')
const 会话名 = token.slice(0, 6)
let 本地端口 = 0
let 本地服务器 = null

/* ── 窗口设置 ─────────────────────────────────────────────────────── */
let 小窗设置 = {
  bounds: null,
  collapsedBounds: null,
  alwaysOnTop: true,
  collapsed: false,
  origins: {},
}

function 规整bounds(b, 最小宽 = 260, 最小高 = 240) {
  if (!b || typeof b !== 'object') return null
  const x = Math.round(Number(b.x)), y = Math.round(Number(b.y))
  const w = Math.round(Number(b.w ?? b.width)), h = Math.round(Number(b.h ?? b.height))
  if (![x, y, w, h].every(Number.isFinite)) return null
  if (w < 最小宽 || w > 2400 || h < 最小高 || h > 2400) return null
  if (x < -20000 || x > 20000 || y < -20000 || y > 20000) return null
  return { x, y, w, h }
}

const 状态文件 = join(数据根, 'state.json')
try {
  const s = JSON.parse(readFileSync(状态文件, 'utf8')) || {}
  const b = 规整bounds(s.bounds)
  if (b) 小窗设置.bounds = b
  if (s.collapsedBounds && typeof s.collapsedBounds === 'object') {
    const cb = 规整bounds({ x: s.collapsedBounds.x, y: s.collapsedBounds.y, w: s.collapsedBounds.w, h: 收起高度 }, 260, 40)
    if (cb) 小窗设置.collapsedBounds = { x: cb.x, y: cb.y, w: cb.w }
  }
  if (typeof s.alwaysOnTop === 'boolean') 小窗设置.alwaysOnTop = s.alwaysOnTop
  if (s.origins && typeof s.origins === 'object') {
    for (const [k, v] of Object.entries(s.origins)) {
      if (typeof k === 'string' && typeof v === 'string') 小窗设置.origins[k] = v
    }
  }
} catch {}

function 写状态() {
  try {
    mkdirSync(数据根, { recursive: true })
    const 文本 = JSON.stringify({
      bounds: 小窗设置.bounds,
      collapsedBounds: 小窗设置.collapsedBounds,
      alwaysOnTop: 小窗设置.alwaysOnTop,
      origins: 小窗设置.origins,
    }, null, 2)
    const tmp = 状态文件 + '.tmp'
    writeFileSync(tmp, 文本, 'utf8')
    try { renameSync(tmp, 状态文件) } catch { writeFileSync(状态文件, 文本, 'utf8'); try { unlinkSync(tmp) } catch {} }
  } catch (e) { 记日志('写状态失败 ' + String(e && e.message || e)) }
}

let 待写状态 = false
let 写状态定时器 = null
function 计划写状态() {
  待写状态 = true
  if (写状态定时器) return
  写状态定时器 = setTimeout(() => {
    写状态定时器 = null
    if (!待写状态) return
    待写状态 = false
    写状态()
  }, 120)
  try { 写状态定时器.unref?.() } catch {}
}
function 立即写状态() {
  if (写状态定时器) { clearTimeout(写状态定时器); 写状态定时器 = null }
  待写状态 = false
  写状态()
}

/* ── 小工具 ───────────────────────────────────────────────────────── */
function 发JSON(res, status, obj) {
  if (res.writableEnded) return
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function 读JSON(req, 上限 = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > 上限) { reject(new Error('请求体太大')); try { req.destroy() } catch {}; return }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        resolve(raw ? JSON.parse(raw) : {})
      } catch { reject(new Error('JSON 解析失败')) }
    })
    req.on('error', reject)
  })
}

function 睡(ms) { return new Promise((r) => setTimeout(r, ms)) }

function 现在文本() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/* ── 任务看板数据（单一 JSON） ─────────────────────────────────────── */
function 规整看板(j) {
  if (!j || typeof j !== 'object' || !Array.isArray(j.groups)) throw new Error('任务看板格式不对：缺少 groups 数组')
  const groups = j.groups.map((g, i) => {
    if (!g || typeof g !== 'object') return { id: `group-${i}`, title: `分组 ${i + 1}`, items: [] }
    const id = typeof g.id === 'string' && g.id.trim() ? g.id.trim() : `group-${i}`
    const title = typeof g.title === 'string' && g.title.trim() ? g.title.trim() : (标准组.find((x) => x.id === id)?.title || id)
    const items = Array.isArray(g.items) ? g.items.filter((it) => it && typeof it === 'object' && it.id != null).map((it) => ({
      ...it, id: String(it.id), text: String(it.text ?? ''), done: it.done === true,
    })) : []
    return { ...g, id, title, items }
  })
  for (const d of 标准组) {
    if (!groups.some((g) => g.id === d.id)) groups.push({ id: d.id, title: d.title, items: [] })
  }
  return { ...j, updated: typeof j.updated === 'string' ? j.updated : '', groups }
}

function 读看板() {
  let raw = ''
  try { raw = readFileSync(看板路径, 'utf8').replace(/^\uFEFF/, '') } catch (e) {
    throw new Error(`读不到任务看板文件：${看板路径}（${e && e.code || e && e.message || e}）`)
  }
  let j
  try { j = JSON.parse(raw) } catch (e) { throw new Error('任务看板 JSON 解析失败：' + String(e && e.message || e)) }
  const board = 规整看板(j)
  const mtime = (() => { try { return statSync(看板路径).mtimeMs } catch { return 0 } })()
  const hash = createHash('sha1').update(raw).digest('hex').slice(0, 16)
  return { board, mtime, hash }
}

function 写看板(board) {
  const 输出 = { ...board, updated: 现在文本(), groups: board.groups }
  const 文本 = JSON.stringify(输出, null, 2) + '\n'
  mkdirSync(dirname(看板路径), { recursive: true })
  const tmp = `${看板路径}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`
  writeFileSync(tmp, 文本, 'utf8')
  try { renameSync(tmp, 看板路径) } catch (e) {
    try { writeFileSync(看板路径, 文本, 'utf8') } finally { try { unlinkSync(tmp) } catch {} }
  }
  return 读看板()
}

function 找条目(board, id) {
  const 目标 = String(id ?? '')
  for (const group of board.groups) {
    const index = group.items.findIndex((it) => String(it.id) === 目标)
    if (index >= 0) return { group, index, item: group.items[index] }
  }
  return null
}

function 组(board, id) {
  return board.groups.find((g) => g.id === id) || null
}

function 确保组(board, id) {
  let g = 组(board, id)
  if (!g) {
    const 标准 = 标准组.find((x) => x.id === id)
    g = { id, title: 标准 ? 标准.title : id, items: [] }
    board.groups.push(g)
  }
  return g
}

function 切换完成(body) {
  const { board } = 读看板()
  const found = 找条目(board, body.id)
  if (!found) throw new Error('找不到这条任务')
  const 设为完成 = body.done === true || body.done === 'true' || body.done === 1
  let 状态变了 = false
  if (设为完成) {
    if (found.group.id === 'done') {
      if (found.item.done !== true) { found.item.done = true; 状态变了 = true }
    } else if (found.item.done === true) {
      // 外部手改成 done:true 但还留在原组：收进已完成组
      const [item] = found.group.items.splice(found.index, 1)
      小窗设置.origins[item.id] = found.group.id
      item.done = true
      确保组(board, 'done').items.push(item)
      状态变了 = true
    } else {
      const [item] = found.group.items.splice(found.index, 1)
      小窗设置.origins[item.id] = found.group.id
      item.done = true
      确保组(board, 'done').items.push(item)
      状态变了 = true
      计划写状态()
    }
  } else {
    if (found.group.id === 'done') {
      const [item] = found.group.items.splice(found.index, 1)
      const 目标 = 小窗设置.origins[item.id]
      const 回组 = 目标 && 目标 !== 'done' && 组(board, 目标) ? 目标 : (组(board, 'today') ? 'today' : (board.groups.find((g) => g.id !== 'done')?.id || 'today'))
      item.done = false
      确保组(board, 回组).items.push(item)
      delete 小窗设置.origins[item.id]
      状态变了 = true
      计划写状态()
    } else if (found.item.done !== false) {
      found.item.done = false
      状态变了 = true
    }
  }
  if (!状态变了) return 读看板()
  return 写看板(board)
}

function 删除任务(body) {
  const { board } = 读看板()
  const found = 找条目(board, body.id)
  if (!found) throw new Error('找不到这条任务')
  const [item] = found.group.items.splice(found.index, 1)
  delete 小窗设置.origins[item.id]
  计划写状态()
  const 结果 = 写看板(board)
  return { ...结果, removed: { item, group: found.group.id, index: found.index } }
}

function 加任务(body) {
  const text = String(body.text ?? '').replace(/\s+/g, ' ').trim()
  if (!text) throw new Error('内容不能为空')
  if (text.length > 120) throw new Error('一条最多 120 个字')
  const { board } = 读看板()
  const 可选 = ['doing', 'today', 'later']
  const gid = 可选.includes(body.group) ? body.group : 'today'
  const g = 确保组(board, gid)
  let id = ''
  do { id = `u-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}` } while (找条目(board, id))
  g.items.push({ id, text, done: false })
  return 写看板(board)
}

function 恢复任务(body) {
  const { board } = 读看板()
  const item = body && body.item
  if (!item || typeof item !== 'object' || item.id == null || !String(item.text ?? '').trim()) throw new Error('恢复内容不对')
  const id = String(item.id)
  if (找条目(board, id)) throw new Error('这条已经在看板里了')
  const 可选 = ['doing', 'today', 'later', 'done']
  const gid = 可选.includes(body.group) ? body.group : 'today'
  const g = 确保组(board, gid)
  const 干净 = { ...item, id, text: String(item.text), done: item.done === true }
  const idx = Math.max(0, Math.min(g.items.length, Number.isFinite(Number(body.index)) ? Math.round(Number(body.index)) : g.items.length))
  g.items.splice(idx, 0, 干净)
  return 写看板(board)
}

/* ── 浏览器窗口控制（PowerShell + Win32） ─────────────────────────── */
function 找浏览器() {
  const 候选 = [
    process.env.DSH_TASK_BOARD_BROWSER,
    join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean)
  for (const p of 候选) { try { if (existsSync(p)) return p } catch {} }
  return ''
}

let 已选浏览器 = ''
function 当前浏览器() { return 已选浏览器 || (已选浏览器 = 找浏览器()) }
function 浏览器进程名() { return basename(当前浏览器() || 'msedge.exe').replace(/\.exe$/i, '') || 'msedge' }
function 助手禁用() { return process.env.DSH_TASK_BOARD_NO_HELPER === '1' }

function 跑助手一次性(额外参数, 超时 = 13000) {
  return new Promise((resolve, reject) => {
    let done = false
    let out = '', err = ''
    const 参数 = ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', 小窗脚本, ...额外参数]
    const child = spawn('powershell.exe', 参数, { windowsHide: true })
    const timer = setTimeout(() => {
      if (done) return
      done = true
      try { child.kill() } catch {}
      reject(new Error('窗口助手超时'))
    }, 超时)
    child.stdout.on('data', (d) => { out += d.toString() })
    child.stderr.on('data', (d) => { err += d.toString() })
    child.on('error', (e) => { if (done) return; done = true; clearTimeout(timer); reject(e) })
    child.on('close', (code) => {
      if (done) return
      done = true; clearTimeout(timer)
      const 最后行 = out.trim().split(/\r?\n/).filter(Boolean).pop() || ''
      try {
        const j = JSON.parse(最后行 || '{}')
        if (j.ok || code === 0) resolve(j)
        else reject(new Error(j.error || err.trim() || ('窗口助手退出 ' + code)))
      } catch {
        reject(new Error(out.trim() || err.trim() || ('窗口助手退出 ' + code)))
      }
    })
  })
}

let 窗口助手 = null
let 助手就绪 = false
let 助手启动中 = null
let 助手序号 = 0
let 助手缓冲 = ''
const 助手等待 = new Map()

function 助手出错(child, err) {
  if (窗口助手 === child) {
    窗口助手 = null
    助手就绪 = false
    助手缓冲 = ''
  }
  for (const [id, p] of 助手等待) {
    try { clearTimeout(p.timer) } catch {}
    try { p.reject(err || new Error('窗口助手已退出')) } catch {}
    助手等待.delete(id)
  }
}

function 启动助手服务() {
  if (助手就绪 && 窗口助手 && 窗口助手.exitCode === null) return Promise.resolve(true)
  if (助手启动中) return 助手启动中
  const 任务 = new Promise((resolve) => {
    let settled = false
    const done = (v) => { if (!settled) { settled = true; resolve(v) } }
    try {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', 小窗脚本, '-Action', 'serve'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      try { child.stdin.on('error', () => {}) } catch {}
      窗口助手 = child
      助手就绪 = false
      助手缓冲 = ''
      const 超时 = setTimeout(() => { if (!助手就绪) { try { child.kill() } catch {}; done(false) } }, 6000)
      try { 超时.unref?.() } catch {}
      child.stdout.on('data', (d) => {
        助手缓冲 += d.toString('utf8')
        let idx
        while ((idx = 助手缓冲.indexOf('\n')) >= 0) {
          const line = 助手缓冲.slice(0, idx).replace(/\r$/, '').trim()
          助手缓冲 = 助手缓冲.slice(idx + 1)
          if (!line) continue
          let j = null
          try { j = JSON.parse(line) } catch { continue }
          if (j && j.ready) { 助手就绪 = true; clearTimeout(超时); done(true); continue }
          if (j && j.id != null) {
            const p = 助手等待.get(j.id)
            if (p) {
              助手等待.delete(j.id)
              clearTimeout(p.timer)
              try { p.resolve(j) } catch {}
            }
          }
        }
      })
      child.stderr.on('data', () => {})
      child.on('error', (e) => { clearTimeout(超时); done(false); 助手出错(child, e) })
      child.on('exit', () => { clearTimeout(超时); done(false); 助手出错(child) })
    } catch { done(false) }
  })
  助手启动中 = 任务
  任务.finally(() => { if (助手启动中 === 任务) 助手启动中 = null })
  return 任务
}

async function 发给助手服务(额外参数, 超时) {
  if (!(await 启动助手服务())) throw new Error('窗口助手服务未起')
  const req = { id: String(++助手序号) }
  for (let i = 0; i + 1 < 额外参数.length; i += 2) {
    const k = String(额外参数[i]).replace(/^-+/, '')
    req[k] = 额外参数[i + 1]
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      助手等待.delete(req.id)
      reject(new Error('窗口助手超时'))
    }, 超时 + 1200)
    try { timer.unref?.() } catch {}
    助手等待.set(req.id, { resolve, reject, timer })
    try {
      窗口助手.stdin.write(JSON.stringify(req) + '\n', 'utf8', (e) => {
        if (!e) return
        const p = 助手等待.get(req.id)
        if (p) { 助手等待.delete(req.id); clearTimeout(p.timer); reject(e) }
      })
    } catch (e) {
      助手等待.delete(req.id); clearTimeout(timer); reject(e)
    }
  })
}

async function 跑助手(额外参数, 超时 = 13000) {
  if (助手禁用()) return { ok: false, error: 'helper disabled for test' }
  try {
    return await 发给助手服务(额外参数, 超时)
  } catch (e) {
    const msg = String(e && e.message || e)
    if (msg.includes('超时')) throw e
    try { return await 跑助手一次性(额外参数, 超时) } catch (e2) { throw e2 }
  }
}

function 关闭助手服务(立刻 = false) {
  const child = 窗口助手
  窗口助手 = null
  助手就绪 = false
  助手缓冲 = ''
  for (const [, p] of 助手等待) { try { clearTimeout(p.timer) } catch {}; try { p.reject(new Error('窗口助手已关闭')) } catch {} }
  助手等待.clear()
  if (!child) return
  try { child.stdin.write(JSON.stringify({ id: 'quit', Action: 'quit' }) + '\n', 'utf8') } catch {}
  if (立刻) { try { child.kill() } catch {}; return }
  setTimeout(() => { try { child.kill() } catch {} }, 300).unref?.()
}

/* ── 打开 / 聚焦 / 摆窗 ───────────────────────────────────────────── */
let 最后心跳 = 0
let 当前窗口号 = ''
let 打开中 = null
let 小窗可见 = false

function 窗口活着() { return !!当前窗口号 && 最后心跳 > 0 && Date.now() - 最后心跳 < 7000 }
function 页面地址() {
  return `http://127.0.0.1:${本地端口}/?t=${token}&wid=${当前窗口号}`
}
function 默认窗目标() { return { x: null, y: null, w: 默认窗宽, h: 默认窗高 } }
function 当前窗目标() { return 规整bounds(小窗设置.bounds) || 默认窗目标() }

function 摆窗参数(目标, 超时 = 9000) {
  const 参数 = ['-Action', 'place', '-Title', 标题, '-ProcessName', 浏览器进程名(), '-Topmost', 小窗设置.alwaysOnTop ? '1' : '0', '-TimeoutMs', String(超时), '-IncludeHidden', '1']
  if (目标 && 目标.x !== null && 目标.x !== undefined && 目标.y !== null && 目标.y !== undefined) {
    参数.push('-X', String(目标.x), '-Y', String(目标.y), '-Width', String(目标.w), '-Height', String(目标.h))
  } else {
    参数.push('-Width', String(目标 && 目标.w || 默认窗宽), '-Height', String(目标 && 目标.h || 默认窗高))
  }
  return 参数
}

async function 摆窗(目标, 超时 = 9000) {
  try {
    const r = await 跑助手(摆窗参数(目标, 超时), 超时 + 1800)
    return r && r.ok ? r : null
  } catch (e) {
    记日志('摆窗失败 ' + String(e && e.message || e))
    return null
  }
}

async function 聚焦窗口() {
  if (助手禁用()) return false
  try {
    const r = await 跑助手(['-Action', 'focus', '-Title', 标题, '-ProcessName', 浏览器进程名(), '-Topmost', 小窗设置.alwaysOnTop ? '1' : '0'], 3500)
    return !!(r && r.ok)
  } catch (e) {
    记日志('聚焦窗口失败 ' + String(e && e.message || e))
    return false
  }
}

async function 查询窗口矩形() {
  if (助手禁用()) return null
  try {
    const r = await 跑助手(['-Action', 'rect', '-Title', 标题, '-ProcessName', 浏览器进程名(), '-IncludeHidden', '1'], 1800)
    if (!r || !r.ok) return null
    return 规整bounds({ x: r.x, y: r.y, w: r.width, h: r.height })
  } catch { return null }
}

function 启动窗口进程(目标) {
  const 浏览器 = 当前浏览器()
  if (!浏览器) throw new Error('没找到 Edge / Chrome 浏览器')
  mkdirSync(join(数据根, 'edge-profile'), { recursive: true })
  当前窗口号 = randomBytes(4).toString('hex')
  最后心跳 = 0
  const 参数 = [
    '--app=' + 页面地址(),
    '--user-data-dir=' + join(数据根, 'edge-profile'),
    '--no-first-run', '--no-default-browser-check', '--disable-sync',
    '--disable-features=Translate,msEdgeTranslate,CalculateNativeWinOcclusion',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--window-size=' + (目标.w || 默认窗宽) + ',' + (目标.h || 默认窗高),
  ]
  if (目标.x !== null && 目标.x !== undefined && 目标.y !== null && 目标.y !== undefined) {
    参数.push('--window-position=' + 目标.x + ',' + 目标.y)
  }
  const child = spawn(浏览器, 参数, { detached: true, stdio: 'ignore', windowsHide: false })
  child.on('error', (e) => 记日志('启动任务看板窗口失败 ' + String(e && e.message || e)))
  child.unref()
}

async function 关闭旧窗口() {
  if (助手禁用()) return
  try { await 跑助手(['-Action', 'closeall', '-Title', 标题, '-ProcessName', 浏览器进程名()], 2500) } catch {}
}

async function 打开小窗() {
  if (打开中) return 打开中
  打开中 = (async () => {
    const t0 = Date.now()
    try {
      if (窗口活着()) {
        const ok = await 聚焦窗口()
        if (ok) {
          记日志(`任务看板唤起 ${Date.now() - t0}ms`)
          return { focused: true, opened: false, fast: true, ms: Date.now() - t0, windowOpen: true, visible: true }
        }
        最后心跳 = 0
        小窗可见 = false
      }
      清旧窗口状态()
      await 关闭旧窗口()
      await 睡(60)
      小窗设置.collapsed = false
      小窗设置.collapsedBounds = null
      计划写状态()
      const 目标 = 当前窗目标()
      启动窗口进程(目标)
      小窗可见 = true
      const r = await 摆窗(目标, 9000)
      if (r) {
        if (!小窗设置.bounds) {
          const 新 = 规整bounds({ x: r.x, y: r.y, w: r.width, h: r.height })
          if (新) { 小窗设置.bounds = 新; 计划写状态() }
        }
      } else {
        小窗可见 = false
        await 关闭旧窗口()
        throw new Error('任务看板窗口没摆出来')
      }
      const 截止 = Date.now() + 5000
      while (Date.now() < 截止 && !窗口活着()) await 睡(100)
      记日志(`任务看板打开 ${Date.now() - t0}ms pageReady=${窗口活着()}`)
      return { focused: false, opened: true, fast: false, ms: Date.now() - t0, pageReady: 窗口活着(), windowOpen: 窗口活着() || 小窗可见, visible: true }
    } finally { 打开中 = null }
  })()
  return 打开中
}

function 清旧窗口状态() {
  if (当前窗口号) {
    // 旧页面如果还开着，稍后心跳会带旧 wid 被忽略
  }
  当前窗口号 = ''
  最后心跳 = 0
  小窗可见 = false
}

async function 收起展开(收起) {
  const 当前 = await 查询窗口矩形()
  if (收起) {
    if (小窗设置.collapsed) return { ok: true, collapsed: true, resized: false }
    const 原bounds = 小窗设置.bounds
    const 宽 = 当前 ? 当前.w : (原bounds ? 原bounds.w : 默认窗宽)
    const 高 = 当前 ? 当前.h : (原bounds ? 原bounds.h : 默认窗高)
    if (!小窗设置.bounds && 宽 >= 260 && 高 >= 240) 小窗设置.bounds = { x: 当前?.x ?? 0, y: 当前?.y ?? 0, w: 宽, h: 高 }
    const x = 当前 ? 当前.x : (小窗设置.bounds ? 小窗设置.bounds.x : null)
    const y = 当前 ? 当前.y : (小窗设置.bounds ? 小窗设置.bounds.y : null)
    小窗设置.collapsed = true
    if (x !== null && y !== null) {
      const r = await 摆窗({ x, y, w: 宽, h: 收起高度 }, 3000)
      if (r) {
        小窗设置.collapsedBounds = { x: r.x, y: r.y, w: r.width }
        小窗设置.bounds = { x: r.x, y: r.y, w: r.width, h: 高 }
      }
    }
    计划写状态()
    return { ok: true, collapsed: true, resized: !!(小窗设置.collapsedBounds) }
  }
  if (!小窗设置.collapsed) return { ok: true, collapsed: false, resized: false }
  小窗设置.collapsed = false
  const 展开 = 规整bounds(小窗设置.bounds) || 默认窗目标()
  const x = 当前 ? 当前.x : (展开.x ?? null)
  const y = 当前 ? 当前.y : (展开.y ?? null)
  const 目标 = { x, y, w: 展开.w || 默认窗宽, h: Math.max(240, 展开.h || 默认窗高) }
  const r = await 摆窗(目标, 3500)
  if (r) {
    小窗设置.bounds = 规整bounds({ x: r.x, y: r.y, w: r.width, h: r.height }) || 目标
    小窗设置.collapsedBounds = null
  }
  计划写状态()
  return { ok: true, collapsed: false, resized: !!r, bounds: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null }
}

/* ── 本机小窗服务（仅 127.0.0.1，带 token） ───────────────────────── */
async function 处理本地请求(req, res) {
  const u = new URL(req.url || '/', 'http://127.0.0.1')
  if (u.searchParams.get('t') !== token) { 发JSON(res, 403, { ok: false, error: 'bad token' }); return }
  const 路径 = u.pathname
  try {
    if (req.method === 'GET' && (路径 === '/' || 路径 === '/window')) {
      const html = readFileSync(小窗页面, 'utf8')
        .replaceAll('__DSH_TOKEN__', token)
        .replaceAll('__DSH_SESSION__', 会话名)
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(html)
      return
    }
    if (req.method === 'GET' && 路径 === '/api/board') {
      try {
        const r = 读看板()
        发JSON(res, 200, {
          ok: true, board: r.board, hash: r.hash, mtime: r.mtime,
          alwaysOnTop: 小窗设置.alwaysOnTop, collapsed: 小窗设置.collapsed,
          windowOpen: 窗口活着(),
        })
      } catch (e) {
        发JSON(res, 200, { ok: false, error: String(e && e.message || e), alwaysOnTop: 小窗设置.alwaysOnTop, collapsed: 小窗设置.collapsed })
      }
      return
    }
    if (req.method === 'GET' && 路径 === '/api/state') {
      发JSON(res, 200, {
        ok: true, bounds: 小窗设置.bounds, collapsed: 小窗设置.collapsed,
        alwaysOnTop: 小窗设置.alwaysOnTop, windowOpen: 窗口活着(), port: 本地端口, file: 看板路径,
      })
      return
    }
    if (req.method === 'POST' && 路径 === '/api/toggle') {
      const body = await 读JSON(req)
      const r = 切换完成(body)
      发JSON(res, 200, { ok: true, board: r.board, hash: r.hash, mtime: r.mtime, alwaysOnTop: 小窗设置.alwaysOnTop })
      return
    }
    if (req.method === 'POST' && 路径 === '/api/add') {
      const body = await 读JSON(req)
      const r = 加任务(body)
      发JSON(res, 200, { ok: true, board: r.board, hash: r.hash, mtime: r.mtime, alwaysOnTop: 小窗设置.alwaysOnTop })
      return
    }
    if (req.method === 'POST' && 路径 === '/api/delete') {
      const body = await 读JSON(req)
      const r = 删除任务(body)
      发JSON(res, 200, { ok: true, board: r.board, hash: r.hash, mtime: r.mtime, removed: r.removed, alwaysOnTop: 小窗设置.alwaysOnTop })
      return
    }
    if (req.method === 'POST' && 路径 === '/api/restore') {
      const body = await 读JSON(req)
      const r = 恢复任务(body)
      发JSON(res, 200, { ok: true, board: r.board, hash: r.hash, mtime: r.mtime, alwaysOnTop: 小窗设置.alwaysOnTop })
      return
    }
    if (req.method === 'POST' && 路径 === '/api/moved') {
      const body = await 读JSON(req)
      const 矩形 = await 查询窗口矩形()
      if (矩形) {
        if (body && body.collapsed) {
          小窗设置.collapsedBounds = { x: 矩形.x, y: 矩形.y, w: 矩形.w }
          if (小窗设置.bounds) 小窗设置.bounds = { ...小窗设置.bounds, x: 矩形.x, y: 矩形.y, w: 矩形.w }
        } else {
          小窗设置.bounds = 矩形
          小窗设置.collapsedBounds = null
        }
        计划写状态()
        发JSON(res, 200, { ok: true, bounds: 小窗设置.bounds, collapsedBounds: 小窗设置.collapsedBounds })
      } else {
        发JSON(res, 200, { ok: true, ignored: true })
      }
      return
    }
    if (req.method === 'POST' && 路径 === '/api/action') {
      const body = await 读JSON(req)
      if (body.action === 'topmost') {
        小窗设置.alwaysOnTop = !!body.value
        计划写状态()
        if (!助手禁用()) {
          try {
            await 跑助手(['-Action', 'topmost', '-Title', 标题, '-ProcessName', 浏览器进程名(), '-Topmost', 小窗设置.alwaysOnTop ? '1' : '0'], 3500)
          } catch (e) { 记日志('置顶切换失败 ' + String(e && e.message || e)) }
        }
        发JSON(res, 200, { ok: true, alwaysOnTop: 小窗设置.alwaysOnTop })
        return
      }
      if (body.action === 'collapse') {
        const r = await 收起展开(!!body.value)
        发JSON(res, 200, r)
        return
      }
      发JSON(res, 400, { ok: false, error: '不认识的 action' })
      return
    }
    if (req.method === 'POST' && 路径 === '/api/heartbeat') {
      const wid = u.searchParams.get('wid') || ''
      if (wid && wid === 当前窗口号) {
        最后心跳 = Date.now()
        发JSON(res, 200, { ok: true, collapsed: 小窗设置.collapsed, alwaysOnTop: 小窗设置.alwaysOnTop })
      } else {
        发JSON(res, 200, { ok: true, stale: true })
      }
      return
    }
    if (req.method === 'POST' && 路径 === '/api/closed') {
      const wid = u.searchParams.get('wid') || ''
      if (!wid || wid !== 当前窗口号) { 发JSON(res, 200, { ok: true, stale: true }); return }
      最后心跳 = 0
      当前窗口号 = ''
      小窗可见 = false
      发JSON(res, 200, { ok: true })
      return
    }
    发JSON(res, 404, { ok: false, error: 'not found' })
  } catch (e) {
    记日志(`本地请求 ${req.method} ${路径} 出错：${String(e && e.stack || e)}`)
    try { 发JSON(res, 400, { ok: false, error: String(e && e.message || e) }) } catch {}
  }
}

function 写运行时信息() {
  try {
    mkdirSync(数据根, { recursive: true })
    writeFileSync(join(数据根, 'runtime.json'), JSON.stringify({
      port: 本地端口, token, updatedAt: new Date().toISOString(), dataFile: 看板路径,
    }, null, 2), 'utf8')
  } catch {}
}

function 启动本地服务() {
  if (本地服务器) return Promise.resolve(本地端口)
  return new Promise((resolve) => {
    let 端口 = 首选端口
    let 试过 = 0
    const server = createServer((req, res) => { 处理本地请求(req, res) })
    本地服务器 = server
    const 失败 = (e) => {
      if (e && e.code === 'EADDRINUSE' && 试过 < 30) { 试过 += 1; 端口 += 1; try { server.listen(端口, '127.0.0.1') } catch {}; return }
      记日志('本地服务启动失败：' + String(e && e.message || e))
      try { server.close() } catch {}
      本地服务器 = null
      resolve(0)
    }
    server.on('error', 失败)
    server.listen(端口, '127.0.0.1', () => {
      本地端口 = Number(端口)
      try { server.unref() } catch {}
      写运行时信息()
      记日志(`任务看板服务已起：http://127.0.0.1:${本地端口}`)
      resolve(本地端口)
    })
  })
}

/* ── DSH 同源桥接接口（主窗口 client 用） ────────────────────────── */
async function 处理DSH(req, res) {
  const u = new URL(req.url || '/', 'http://127.0.0.1')
  const 子路径 = u.pathname.replace(/^\/dsh-task-board/, '') || '/'
  if (req.method === 'GET' && 子路径 === '/info') {
    发JSON(res, 200, { ok: true, port: 本地端口, windowOpen: 窗口活着(), visible: 小窗可见, file: 看板路径 }); return
  }
  if (req.method === 'POST' && 子路径 === '/open') {
    try {
      const r = await 打开小窗()
      发JSON(res, 200, { ok: true, port: 本地端口, windowOpen: 窗口活着(), visible: 小窗可见, ...r }); return
    } catch (e) {
      发JSON(res, 200, { ok: false, error: String(e && e.message || e), port: 本地端口, windowOpen: 窗口活着(), visible: 小窗可见 }); return
    }
  }
  发JSON(res, 404, { ok: false, error: 'not found' })
}

/* ── 插件入口 ─────────────────────────────────────────────────────── */
export function apply(ctx) {
  try {
    mkdirSync(数据根, { recursive: true })
    记日志('［apply］dsh-task-board 宿主半边已起（独立悬浮任务看板）')
    启动本地服务()
    if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer'], (webCtx) => {
        webCtx.effect(() => webCtx.webServer.register({
          kind: 'prefix',
          path: '/dsh-task-board',
          handler: async (req, res) => {
            try { await 处理DSH(req, res) } catch (e) {
              记日志(`处理 ${req.method} ${req.url} 出错：${String(e && e.stack || e)}`)
              try { 发JSON(res, 500, { ok: false, error: String(e && e.message || e) }) } catch {}
            }
          },
        }), 'dsh-task-board: web api')
      })
    }
    try {
      if (ctx && typeof ctx.on === 'function') {
        ctx.on('dispose', () => {
          try { 立即写状态() } catch {}
          try { 本地服务器?.close() } catch {}
          ;(async () => {
            try { await 跑助手(['-Action', 'closeall', '-Title', 标题, '-ProcessName', 浏览器进程名()], 1800) } catch {}
            finally { try { 关闭助手服务() } catch {} }
          })()
        })
      }
    } catch {}
  } catch (e) {
    记日志('注册失败：' + String(e && e.stack || e))
  }
}