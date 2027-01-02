#!/usr/bin/env node
'use strict'
// WeiboGreen Portable CLI (Node.js >= 20, zero external dependencies).
// Compatible with WeiboGreen Windows archive layout and archive.html.

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const WG = require('./core.js')

const DEFAULT_HOME = __dirname
const DEFAULT_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const ALLOWED_MEDIA_HOST_RE =
  /(^|\.)(sinaimg\.cn|weibocdn\.com|weibocdn\.cn|weibo\.com|weibo\.cn|sinajs\.cn|sina\.com\.cn)$/i

const HELP_TEXT = `WeiboGreen CLI — 跨平台绿色版微博收藏归档与排序命令行工具（Node.js 零依赖）

用法:
  weibogreen <command> [subcommand] [options]
  node cli.js <command> [subcommand] [options]

命令:
  auth status                        检查本地 Cookie 配置状态（不输出明文）
  auth login [选项]                  微博扫码登录并自动保存 Cookie 到便携目录
                                     （--qr-only 仅生成二维码，--wait 继续等待扫码）
  auth set (--cookie-file FILE | --stdin)
                                     保存 Cookie 到便携数据目录（0600 权限）
  auth clear                         清除本地保存的 Cookie

  favorites list [选项]              拉取并按指定方式排序收藏夹
  favorites download [选项]          按排序顺序下载收藏夹（默认仅含媒体）

  post read <id-or-url> [选项]       读取单条微博正文、编辑记录和媒体信息
  post download <id-or-url> [选项]   下载单条微博到归档目录

  help                               显示此帮助信息

通用选项:
  --data-dir DIR       便携数据目录（默认: 工具旁的 WeiboGreen.Data）
  --output DIR         归档输出目录（默认: 工具旁的 微博收藏归档 或 folder.txt 配置）
  --cookie-file FILE   临时指定 Cookie 文件路径（优先于本地保存；环境变量 WEIBO_COOKIE 也可用）
  --json               以纯 JSON 输出结果到 stdout（进度日志输出到 stderr，方便 AI 调用）
  --mock-file FILE     离线调试/测试：从 JSON 文件读取模拟接口响应
  --delay-ms N         请求间隔毫秒数（默认: 850）

排序选项（用于 favorites list / download）:
  --sort VALUE         fav | publish | author | media | id
                       也支持简写: fav-asc, fav-desc, publish-asc, publish-desc,
                       author-asc, author-desc, media-asc, media-desc, id-asc, id-desc,
                       reverse / oldest（等同 fav-asc）
  --order asc|desc     asc（正序/最早优先）| desc（逆序/最新优先）
                       默认值: fav + desc（最新收藏优先）
                       防饥饿推荐: --sort fav --order asc（最早收藏优先）

筛选与分页选项:
  --filter TEXT        按作者、正文或 ID 关键词筛选（不区分大小写）
  --limit N            仅处理排序后的前 N 条
  --offset N           跳过排序后的前 N 条（默认: 0）
  --max-pages N        最多抓取收藏夹前 N 页（默认: 不限）
  --media-only         仅处理含图片或视频的微博（favorites download 默认开启）
  --include-text       在 favorites download 中也下载纯文字微博

下载选项:
  --pack               每条微博单独建目录含 post.json（默认开启）
  --no-pack            媒体与 metadata 分开保存
  --skip-existing      跳过已核验的相同归档（默认开启）
  --no-skip-existing   强制重新保存到带数字后缀的新目录
  --force-history      强制检查编辑历史记录
  --version auto|N     仅用于 post download：auto 或指定编辑记录序号
  --dry-run            只列出计划执行的条目，不写入文件、不取消收藏
  --unfavorite         下载并核验成功后尝试取消收藏（默认关闭）
  --confirm-unfavorite 与 --unfavorite 同时提供才允许执行取消收藏

退出码:
  0  成功
  1  运行时错误（或存在下载失败项）
  2  参数错误
  3  未配置 Cookie 或登录失效
`

class UsageError extends Error {
  constructor(msg) {
    super(msg)
    this.exitCode = 2
  }
}
class AuthError extends Error {
  constructor(msg) {
    super(msg)
    this.exitCode = 3
  }
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex').toUpperCase()
}

function safeName(value, limit) {
  let s = String(value || '')
    .replace(/[\x00-\x1F<>:"/\\|?*\u202A-\u202E\u2066-\u2069]/g, '_')
    .trim()
  if (s.length > limit) s = s.slice(0, limit)
  if (s.length > 0) {
    const code = s.charCodeAt(s.length - 1)
    if (code >= 0xd800 && code <= 0xdbff) s = s.slice(0, -1)
  }
  s = s.replace(/[ .]+$/, '')
  if (!s || /^(CON|PRN|AUX|NUL|COM\d|LPT\d)(\.|$)/i.test(s)) s = '_' + s
  return s
}

function detectExt(buf, type) {
  const b = buf
  const ascii = b.toString('ascii')
  if (type === 'video') {
    if (ascii.length >= 12 && ascii.slice(4, 8) === 'ftyp') {
      return ascii.slice(8, 11) === 'qt ' ? 'mov' : 'mp4'
    }
    if (b.length >= 4 && b[0] === 26 && b[1] === 69 && b[2] === 223 && b[3] === 163) {
      return 'webm'
    }
  } else if (b.length >= 12) {
    if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'jpg'
    if (b[0] === 137 && ascii.slice(1, 4) === 'PNG') return 'png'
    if (ascii.startsWith('GIF8')) return 'gif'
    if (ascii.slice(8, 12) === 'WEBP') return 'webp'
    if (ascii.slice(4, 12) === 'ftypavif') return 'avif'
  }
  throw Error('返回内容不是可识别的图片或视频')
}

function checkMediaUrl(rawUrl) {
  let u
  try {
    u = new URL(rawUrl)
  } catch {
    throw Error('非微博媒体地址')
  }
  if (
    u.protocol !== 'https:' ||
    u.port !== '' ||
    u.username !== '' ||
    u.password !== '' ||
    !ALLOWED_MEDIA_HOST_RE.test(u.hostname)
  ) {
    throw Error('非微博媒体地址')
  }
  return u
}

function fingerprintPost(p) {
  const key = {
    complete: p.mediaComplete,
    posts: (p.posts || []).map((x) => ({
      a: x.postId,
      b: x.text,
      c: x.mediaVersion,
      d: x.mediaVersionText,
      e: x.full,
    })),
    media: (p.media || []).map((x) => ({
      t: x.type,
      id: x.id,
      u: (x.candidates || []).map((o) => String(o).split('?')[0]),
    })),
    warnings: p.warnings || [],
  }
  return sha256Hex(Buffer.from(JSON.stringify(key), 'utf8'))
}

function matchesArchive(metaFile, folder, fingerprint) {
  try {
    const old = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
    if (String(old.fingerprint || '') !== fingerprint) return false
    return (old.media || []).every((m) => {
      const name = String(m.filename || '')
      if (!/^\d+\.[a-z0-9]+$/.test(name)) return false
      const st = fs.statSync(path.join(folder, name))
      return st.isFile() && st.size === Number(m.bytes)
    })
  } catch {
    return false
  }
}

function parseCookieHeader(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^Cookie:\s*/i, '')
    .replace(/[\r\n]+/g, '; ')
  return cleaned
}

function getXsrfToken(cookie) {
  for (const part of String(cookie || '').split(/;\s*/)) {
    if (part.startsWith('XSRF-TOKEN=')) {
      return decodeURIComponent(part.slice('XSRF-TOKEN='.length))
    }
  }
  return ''
}

function parseArgs(argv) {
  const positionals = []
  const flags = {}
  const boolFlags = new Set([
    'json',
    'stdin',
    'dry-run',
    'media-only',
    'include-text',
    'pack',
    'no-pack',
    'skip-existing',
    'no-skip-existing',
    'force-history',
    'unfavorite',
    'confirm-unfavorite',
    'qr-only',
    'wait',
    'help',
  ])
  const valueFlags = new Set([
    'data-dir',
    'output',
    'cookie-file',
    'mock-file',
    'delay-ms',
    'qr-out',
    'timeout-sec',
    'sort',
    'order',
    'filter',
    'limit',
    'offset',
    'max-pages',
    'version',
  ])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h') {
      flags.help = true
      continue
    }
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq)
      if (boolFlags.has(name)) {
        flags[name] = eq === -1 ? true : arg.slice(eq + 1) !== 'false'
        continue
      }
      if (valueFlags.has(name)) {
        if (eq !== -1) {
          flags[name] = arg.slice(eq + 1)
        } else {
          if (i + 1 >= argv.length) throw new UsageError(`选项 --${name} 缺少参数`)
          flags[name] = argv[++i]
        }
        continue
      }
      throw new UsageError(`未知选项: --${name}`)
    }
    positionals.push(arg)
  }
  return { positionals, flags }
}

function parseIntFlag(value, name, min = 0) {
  if (value == null) return null
  if (!/^\d+$/.test(String(value))) throw new UsageError(`--${name} 必须是非负整数`)
  const n = Number(value)
  if (n < min) throw new UsageError(`--${name} 必须 >= ${min}`)
  return n
}

function resolvePaths(flags) {
  const dataDir = path.resolve(flags['data-dir'] || path.join(DEFAULT_HOME, 'WeiboGreen.Data'))
  const cookiePath = path.join(dataDir, 'cookie.txt')
  const folderCfg = path.join(dataDir, 'folder.txt')
  let outputDir = path.join(DEFAULT_HOME, '微博收藏归档')
  if (flags.output) {
    outputDir = path.resolve(flags.output)
  } else if (fs.existsSync(folderCfg)) {
    const saved = fs.readFileSync(folderCfg, 'utf8').trim()
    if (saved) outputDir = path.resolve(saved)
  }
  return { dataDir, cookiePath, folderCfg, outputDir }
}

function readCookie(flags, paths) {
  if (flags['cookie-file']) {
    const file = path.resolve(flags['cookie-file'])
    if (!fs.existsSync(file)) throw new UsageError(`找不到 Cookie 文件: ${file}`)
    const val = parseCookieHeader(fs.readFileSync(file, 'utf8'))
    return { cookie: val, source: 'cookie-file' }
  }
  if (process.env.WEIBO_COOKIE) {
    const val = parseCookieHeader(process.env.WEIBO_COOKIE)
    if (val) return { cookie: val, source: 'env:WEIBO_COOKIE' }
  }
  if (fs.existsSync(paths.cookiePath)) {
    const val = parseCookieHeader(fs.readFileSync(paths.cookiePath, 'utf8'))
    if (val) return { cookie: val, source: 'data-dir' }
  }
  return { cookie: '', source: 'none' }
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function writeSecretFile(filePath, content) {
  ensureDir(path.dirname(filePath))
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    // NTFS/FUSE may ignore POSIX chmod
  }
}

function collectSetCookies(res, jar) {
  const list =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : []
  for (const header of list) {
    const first = String(header).split(';')[0]
    const eq = first.indexOf('=')
    if (eq <= 0) continue
    const name = first.slice(0, eq).trim()
    const val = first.slice(eq + 1).trim()
    if (!name) continue
    if (!val || /max-age=0/i.test(header)) jar.delete(name)
    else jar.set(name, val)
  }
}

function serializeJar(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

async function createQrLogin(paths, qrOutOverride) {
  const headers = {
    Referer: 'https://weibo.com/',
    'User-Agent': DEFAULT_UA,
  }
  const r = await fetch('https://passport.weibo.com/sso/v2/qrcode/image?entry=miniblog&size=280', {
    headers,
    signal: AbortSignal.timeout(15000),
  })
  if (!r.ok) throw Error(`获取二维码失败: HTTP ${r.status}`)
  const data = await r.json()
  if (data.retcode !== 20000000 || !data.data?.qrid || !data.data?.image) {
    throw Error(data.msg || '获取二维码返回异常')
  }
  const qrUrl = String(data.data.image).replace(/^http:/, 'https:')
  const imgRes = await fetch(qrUrl, {
    headers,
    signal: AbortSignal.timeout(15000),
  })
  if (!imgRes.ok) throw Error(`下载二维码图片失败: HTTP ${imgRes.status}`)
  const buf = Buffer.from(await imgRes.arrayBuffer())
  const qrPath = path.resolve(qrOutOverride || path.join(paths.dataDir, 'login-qr.png'))
  ensureDir(path.dirname(qrPath))
  fs.writeFileSync(qrPath, buf)
  const sessionPath = path.join(paths.dataDir, 'qr-session.json')
  writeSecretFile(
    sessionPath,
    JSON.stringify({ qrid: data.data.qrid, qrPath, createdAt: Date.now() }, null, 2) + '\n',
  )
  return { qrid: data.data.qrid, qrPath, sessionPath }
}

async function pollQrLogin({ qrid, qrPath, sessionPath, cookiePath, timeoutSec, logProgress }) {
  const headers = {
    Referer: 'https://weibo.com/',
    'User-Agent': DEFAULT_UA,
  }
  const deadline = Date.now() + timeoutSec * 1000
  let lastCode = null
  const jar = new Map()
  while (Date.now() < deadline) {
    const checkUrl =
      'https://passport.weibo.com/sso/v2/qrcode/check?entry=miniblog&qrid=' +
      encodeURIComponent(qrid) +
      '&_=' +
      Date.now()
    const r = await fetch(checkUrl, { headers, signal: AbortSignal.timeout(15000) })
    collectSetCookies(r, jar)
    if (!r.ok) throw Error(`检查扫码状态失败: HTTP ${r.status}`)
    const rawText = await r.text()
    let data
    try {
      const trimmed = rawText.trim()
      const jsonText = trimmed.startsWith('{')
        ? trimmed
        : trimmed.replace(/^[^(]*\(/, '').replace(/\);?\s*$/, '')
      data = JSON.parse(jsonText)
    } catch {
      throw Error(`扫码检查返回非 JSON: ${rawText.slice(0, 120)}`)
    }
    const code = Number(data.retcode)
    if (code !== lastCode) {
      if (code === 50114001) logProgress(`等待微博扫码… 二维码: ${qrPath}`)
      else if (code === 50114002) logProgress('已扫码，请在手机微博上点击「确认登录」…')
      else if (code !== 20000000) logProgress(`扫码状态 retcode=${code} msg=${data.msg || ''}`)
      lastCode = code
    }
    if (code === 50114003) {
      throw Error('二维码已过期，请重新运行 auth login')
    }
    if (code === 50114004) {
      throw Error('该二维码已登录或已被消费，请重新运行 auth login')
    }
    if (code === 20000000) {
      const payload = data.data && typeof data.data === 'object' ? data.data : {}
      logProgress(
        `已确认登录（dataKeys=${Object.keys(payload).join(',') || 'none'}），正在换取微博 Cookie…`,
      )
      const alt = payload.alt || data.alt || ''
      const directUrl = payload.url || data.url || ''
      let loginData = {}
      const followChain = async (startUrl) => {
        let nextUrl = startUrl
        let lastParsed = {}
        for (let hop = 0; hop < 10 && nextUrl; hop++) {
          let parsedUrl
          try {
            parsedUrl = new URL(nextUrl)
          } catch {
            break
          }
          if (
            parsedUrl.protocol !== 'https:' ||
            !/^([a-z0-9-]+\.)*(weibo\.com|weibo\.cn|sina\.com\.cn)$/i.test(parsedUrl.hostname)
          ) {
            break
          }
          const res = await fetch(nextUrl, {
            headers: { ...headers, Cookie: serializeJar(jar) },
            redirect: 'manual',
            signal: AbortSignal.timeout(15000),
          })
          // Prefer cookies set by *.weibo.com over *.sina.com.cn when names collide (e.g. SUB).
          const isWeiboDomain = /(^|\.)weibo\.com$/i.test(parsedUrl.hostname)
          const setCookies =
            typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
          for (const header of setCookies) {
            const first = String(header).split(';')[0]
            const eq = first.indexOf('=')
            if (eq <= 0) continue
            const name = first.slice(0, eq).trim()
            const val = first.slice(eq + 1).trim()
            if (!name) continue
            if (!val || /max-age=0/i.test(header)) {
              if (isWeiboDomain) jar.delete(name)
            } else if (isWeiboDomain || !jar.has(name)) {
              jar.set(name, val)
            }
          }
          const loc = res.headers.get('location')
          const bodyText = await res.text()
          try {
            const parsed = JSON.parse(bodyText)
            if (parsed && typeof parsed === 'object') lastParsed = parsed
          } catch {}
          nextUrl = loc ? new URL(loc, parsedUrl).href : ''
        }
        return lastParsed
      }

      if (alt && /^https:\/\//i.test(String(alt))) {
        loginData = await followChain(String(alt))
      } else if (alt) {
        const loginUrl =
          'https://passport.weibo.com/sso/v2/login?entry=miniblog&returntype=TEXT&crossdomain=1&cdult=3&domain=weibo.com&alt=' +
          encodeURIComponent(String(alt)) +
          '&savestate=30'
        loginData = await followChain(loginUrl)
      } else if (directUrl && /^https:\/\//i.test(String(directUrl))) {
        loginData = await followChain(String(directUrl))
      } else {
        throw Error(
          `扫码已确认（20000000）但未找到 alt/url 票据，返回字段: top=${Object.keys(data).join(',')} data=${Object.keys(payload).join(',')}`,
        )
      }

      const crossList = Array.isArray(loginData.crossDomainUrlList)
        ? loginData.crossDomainUrlList
        : []
      for (const u of crossList) {
        if (!/^https:\/\/([a-z0-9-]+\.)*(weibo\.com|weibo\.cn|sina\.com\.cn)\//i.test(u)) continue
        try {
          await followChain(u)
        } catch {
          // Best effort per cross-domain endpoint.
        }
      }
      // Hit weibo.com once to pick up XSRF-TOKEN if missing.
      if (!jar.has('XSRF-TOKEN')) {
        try {
          const wr = await fetch('https://weibo.com/ajax/statuses/mymblog?uid=0&page=1', {
            headers: {
              ...headers,
              Accept: 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              Cookie: serializeJar(jar),
            },
            redirect: 'manual',
            signal: AbortSignal.timeout(15000),
          })
          collectSetCookies(wr, jar)
        } catch {}
      }
      const cookie = serializeJar(jar)
      if (!cookie || (!jar.has('SUB') && !jar.has('SUBP'))) {
        throw Error(
          `扫码成功但未取得有效微博 Cookie（已收到字段: ${[...jar.keys()].join(',') || '无'}）`,
        )
      }
      // Verify the saved cookie actually authenticates against weibo.com AJAX API.
      const verifyRes = await fetch('https://weibo.com/ajax/favorites/all_fav?page=1&with_total=true', {
        headers: {
          ...headers,
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: cookie,
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
      })
      collectSetCookies(verifyRes, jar)
      const verifyText = await verifyRes.text()
      let verifyOk = null
      try {
        verifyOk = Number(JSON.parse(verifyText).ok)
      } catch {}
      if (verifyOk === -100) {
        throw Error(
          `扫码后换取的 Cookie 未通过 weibo.com 校验（ok=-100，已收到字段: ${[...jar.keys()].join(',')}）`,
        )
      }
      const finalCookie = serializeJar(jar)
      writeSecretFile(cookiePath, finalCookie + '\n')
      try {
        if (fs.existsSync(sessionPath)) fs.unlinkSync(sessionPath)
      } catch {}
      try {
        if (qrPath && fs.existsSync(qrPath)) fs.unlinkSync(qrPath)
      } catch {}
      return {
        ok: true,
        loggedIn: true,
        uid: String(loginData.uid || ''),
        nick: String(loginData.nick || ''),
        hasXsrfToken: jar.has('XSRF-TOKEN'),
        cookiePath,
      }
    }
    await WG.sleep(1000)
  }
  throw Error(`等待扫码超时（${timeoutSec} 秒）`)
}

function createApiClient({ cookie, mockFile }) {
  if (mockFile) {
    const data = JSON.parse(fs.readFileSync(path.resolve(mockFile), 'utf8'))
    const mockMedia = data.media || {}
    return {
      isMock: true,
      async api(kind, id = '0', page = 1) {
        if (kind === 'favorites') {
          if (Array.isArray(data.favoritePages)) {
            const idx = page - 1
            if (idx < 0 || idx >= data.favoritePages.length) {
              return { ok: 1, data: { status: [], total_number: data.total || 0 }, total_page: data.favoritePages.length }
            }
            return data.favoritePages[idx]
          }
          if (data.favorites) return data.favorites
          throw Error('mock 文件缺少 favorites 或 favoritePages')
        }
        if (kind === 'show') {
          const item = data.posts?.[id] || data.show?.[id]
          if (!item) throw Error(`mock 文件缺少博文: ${id}`)
          return item
        }
        if (kind === 'longtext') {
          const item = data.longtext?.[id]
          if (!item) throw Error(`mock 文件缺少长文: ${id}`)
          return item
        }
        if (kind === 'editHistory') {
          const hist = data.editHistory?.[id]
          if (!hist) return { total: 0, statuses: [] }
          if (Array.isArray(hist)) return hist[page - 1] || { total: 0, statuses: [] }
          return hist
        }
        if (kind === 'account') {
          return data.account || { uid: '100001', name: 'MockUser' }
        }
        throw Error(`不支持的请求类型: ${kind}`)
      },
      async downloadMedia(rawUrl, tmpPath, type) {
        const entry = mockMedia[rawUrl]
        if (entry === 'fail') throw Error('模拟下载失败')
        const bytes =
          typeof entry === 'string' && entry.startsWith('base64:')
            ? Buffer.from(entry.slice(7), 'base64')
            : Buffer.from(
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
                'base64',
              )
        fs.writeFileSync(tmpPath, bytes)
        return detectExt(bytes, type)
      },
      async unfavorite() {
        return 'simulated'
      },
    }
  }

  if (!cookie) {
    throw new AuthError('未配置微博 Cookie。请先运行 auth set，或传入 --cookie-file / WEIBO_COOKIE。')
  }

  const baseHeaders = {
    Accept: 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
    Referer: 'https://weibo.com/',
    'User-Agent': DEFAULT_UA,
    Cookie: cookie,
  }

  async function api(kind, id = '0', page = 1) {
    const sid = String(id)
    const spage = String(page)
    if (!/^[a-zA-Z0-9]{1,32}$/.test(sid) || !/^\d{1,7}$/.test(spage)) {
      throw Error('编号或页码无效')
    }
    let relPath
    if (kind === 'show') relPath = `statuses/show?id=${sid}`
    else if (kind === 'editHistory') relPath = `statuses/editHistory?mid=${sid}&page=${spage}`
    else if (kind === 'longtext') relPath = `statuses/longtext?id=${sid}`
    else if (kind === 'favorites') relPath = `favorites/all_fav?page=${spage}&with_total=true`
    else throw Error(`不支持的请求类型: ${kind}`)

    const res = await fetch(`https://weibo.com/ajax/${relPath}`, {
      method: 'GET',
      headers: baseHeaders,
      redirect: 'manual',
      signal: AbortSignal.timeout(25000),
    })
    if (res.status === 301 || res.status === 302) {
      throw new AuthError('登录可能已失效（接口发生跳转），请更新 Cookie')
    }
    if (!res.ok) throw Error(`HTTP ${res.status}`)
    const text = await res.text()
    if (!text.trimStart().startsWith('{')) {
      throw new AuthError('返回非 JSON 内容，请检查 Cookie 是否有效或是否触发验证')
    }
    const data = WG.parseAPI(text)
    if (Number(data.ok) === -100) {
      throw new AuthError('登录状态未生效或已失效（ok=-100），请重新扫码登录')
    }
    if (data.ok === 0 || data.ok === false || data.ok === '0' || data.error) {
      throw Error(data.msg || data.message || data.error || '请检查登录状态或博文权限')
    }
    return data
  }

  async function downloadMedia(rawUrl, tmpPath, type) {
    let uri = checkMediaUrl(rawUrl)
    for (let i = 0; i < 5; i++) {
      checkMediaUrl(uri.href)
      const res = await fetch(uri.href, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Referer: 'https://weibo.com/',
          'User-Agent': DEFAULT_UA,
        },
        signal: AbortSignal.timeout(45000),
      })
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        uri = new URL(res.headers.get('location'), uri)
        continue
      }
      if (!res.ok) throw Error(`HTTP ${res.status}`)
      const contentLen = res.headers.get('content-length')
      const expected = contentLen && /^\d+$/.test(contentLen) ? Number(contentLen) : null
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length < 16 || (expected !== null && buf.length !== expected)) {
        throw Error('文件不完整')
      }
      fs.writeFileSync(tmpPath, buf)
      return detectExt(buf, type)
    }
    throw Error('媒体重定向次数过多')
  }

  async function unfavorite(mid) {
    if (!/^\d{6,24}$/.test(String(mid))) return 'account'
    const xsrf = getXsrfToken(cookie)
    if (!xsrf) return 'account'
    const checkState = async () => {
      const res = await fetch(`https://weibo.com/ajax/statuses/show?id=${mid}`, {
        method: 'GET',
        headers: baseHeaders,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) throw Error()
      let s = WG.parseAPI(await res.text())
      if (s.data && !s.mid) s = s.data
      if (String(s.idstr || s.mid || s.id) !== String(mid)) throw Error()
      if (s.favorited === true || s.favorited === 1 || s.favorited === '1') return true
      if (s.favorited === false || s.favorited === 0 || s.favorited === '0') return false
      throw Error()
    }
    let active
    try {
      active = await checkState()
    } catch {
      return 'check'
    }
    if (!active) return 'absent'
    try {
      const res = await fetch('https://weibo.com/ajax/statuses/destoryFavorites', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: {
          ...baseHeaders,
          'X-XSRF-TOKEN': xsrf,
          'Content-Type': 'application/json;charset=UTF-8',
        },
        body: JSON.stringify({ id: String(mid) }),
      })
      const v = WG.parseAPI(await res.text())
      if (!res.ok || Number(v.ok) !== 1) return 'rejected'
      if (
        String(v.status?.idstr || v.status?.mid || v.status?.id) === String(mid) &&
        v.status?.favorited === false
      ) {
        return 'removed'
      }
      if (!(await checkState())) return 'removed'
    } catch {
      // fall through to unknown
    }
    return 'unknown'
  }

  return { isMock: false, api, downloadMedia, unfavorite }
}

async function savePost({ post, outputDir, pack, force, client, logProgress }) {
  if (!post.fullTextComplete) throw Error('正文未完整取得，请重新读取后归档')
  const id = safeName(post.favoriteId, 32)
  const date = safeName(post.dateStamp, 12)
  const author = safeName(post.author, 36)
  const parent = pack ? outputDir : path.join(outputDir, '媒体', author)
  const stem = pack ? `${date}_${author}_${id}` : `${date}_${id}`
  const fingerprint = fingerprintPost(post)
  let folder = path.join(parent, stem)
  let meta = pack ? path.join(folder, 'post.json') : path.join(outputDir, 'metadata', `${id}.json`)

  for (let n = 2; fs.existsSync(folder) || fs.existsSync(meta); n++) {
    if (!force && fs.existsSync(folder) && fs.statSync(folder).isDirectory() && matchesArchive(meta, folder, fingerprint)) {
      return { folder, meta, skip: true, fallback: 0, verifiedMid: '' }
    }
    folder = path.join(parent, `${stem}_${n}`)
    meta = pack ? path.join(folder, 'post.json') : path.join(outputDir, 'metadata', `${id}_${n}.json`)
  }

  ensureDir(parent)
  const stage = path.join(parent, `.wg-${fingerprint.slice(0, 20)}`)
  ensureDir(stage)
  if (fs.lstatSync(stage).isSymbolicLink()) throw Error('暂存目录不可为链接')

  const errors = []
  const items = post.media || []
  const savedMedia = []
  let fallback = 0

  for (let i = 0; i < items.length; i++) {
    const m = { ...items[i] }
    const choices = Array.from(m.candidates || [])
    m.key = `${m.source}-${i + 1}`
    const num = String(i + 1).padStart(2, '0')
    const tmp = path.join(stage, `${num}.part`)
    const marker = path.join(stage, `${num}.json`)
    let reused = false

    if (fs.existsSync(marker)) {
      try {
        const cached = JSON.parse(fs.readFileSync(marker, 'utf8'))
        const name = String(cached.filename || '')
        const choice = Number(cached.candidateIndex)
        if (
          new RegExp(`^${num}\\.[a-z0-9]+$`).test(name) &&
          choice >= 0 &&
          choice < choices.length &&
          fs.statSync(path.join(stage, name)).size === Number(cached.bytes)
        ) {
          m.ext = path.extname(name).slice(1)
          m.filename = name
          m.candidateIndex = choice
          m.bytes = cached.bytes
          m.url = choices[choice].split('?')[0]
          delete m.candidates
          if (choice > 0) fallback++
          savedMedia.push(m)
          reused = true
        }
      } catch {
        // Incomplete marker; download again.
      }
    }
    if (reused) continue

    let ok = false
    let reason = ''
    for (let j = 0; j < choices.length && !ok; j++) {
      for (let attempt = 0; attempt <= 2; attempt++) {
        if (logProgress) {
          logProgress(
            `${author} · ${i + 1}/${items.length}` +
              (j > 0 ? ` · 备用源 ${j}` : '') +
              (attempt > 0 ? ` · 重试 ${attempt}` : ''),
          )
        }
        try {
          const ext = await client.downloadMedia(choices[j], tmp, m.type)
          const name = `${num}.${ext}`
          const target = path.join(stage, name)
          if (fs.existsSync(target)) fs.unlinkSync(target)
          fs.renameSync(tmp, target)
          const bytes = fs.statSync(target).size
          m.ext = ext
          m.filename = name
          m.bytes = bytes
          m.candidateIndex = j
          m.url = choices[j].split('?')[0]
          delete m.candidates
          fs.writeFileSync(marker, JSON.stringify({ filename: name, bytes, candidateIndex: j }), 'utf8')
          if (j > 0) fallback++
          savedMedia.push(m)
          ok = true
          break
        } catch (err) {
          reason = err.message
          if (fs.existsSync(tmp)) {
            try {
              fs.unlinkSync(tmp)
            } catch {}
          }
          if (client.isMock || /403|404|不是可识别|非微博媒体地址/.test(reason)) break
        }
        if (attempt < 2) await WG.sleep(700 * (1 << attempt))
      }
    }
    if (!ok) errors.push(`第 ${num} 项下载失败，${reason}`)
  }

  if (errors.length) {
    throw Error(`${errors.join('；')}。其余成功项已暂存，重试将复用`)
  }

  const record = { ...post, media: savedMedia, fingerprint }
  const output = JSON.stringify(record)
  const valid = new Set(savedMedia.map((m) => m.filename))
  for (const name of fs.readdirSync(stage)) {
    if (!valid.has(name) && /^\d+\.(jpg|mp4|png|gif|webp|webm|avif|mov|part|json)$/.test(name)) {
      fs.unlinkSync(path.join(stage, name))
    }
  }
  if (pack) {
    fs.writeFileSync(path.join(stage, 'post.json'), output, 'utf8')
  } else {
    ensureDir(path.dirname(meta))
  }
  fs.renameSync(stage, folder)
  if (!pack) {
    try {
      fs.writeFileSync(meta, output, { encoding: 'utf8', flag: 'wx' })
    } catch (err) {
      fs.renameSync(folder, stage)
      throw err
    }
  }
  if (!matchesArchive(meta, folder, fingerprint)) {
    throw Error('写入后核验失败，已保留收藏')
  }
  const source = record.posts?.[0]
  const verifiedMid =
    record.mediaComplete && !(record.warnings || []).length && source?.postId === record.favoriteId
      ? String(source.id || '')
      : ''
  return { folder, meta, skip: false, fallback, verifiedMid }
}

async function fetchAllFavorites({ client, maxPages, delayMs, logProgress }) {
  const map = new Map()
  let favIndex = 0
  let total = null
  let pages = null
  let fetchedPages = 0

  for (let page = 1; ; page++) {
    if (maxPages != null && page > maxPages) break
    if (logProgress) logProgress(`正在读取收藏 · 第 ${page} 页`)
    const data = WG.favorites(await client.api('favorites', '0', page))
    fetchedPages++
    total = data.total
    pages = data.pages
    const prevSize = map.size
    for (const item of data.rows) {
      const entry = WG.favoriteEntry(item, favIndex++)
      if (!entry) continue
      if (!map.has(entry.id)) {
        map.set(entry.id, entry)
      }
    }
    if (data.rows.length && map.size === prevSize && data.rows.some((x) => !+x.deleted)) {
      throw Error('收藏分页重复或格式异常，已暂停')
    }
    const over =
      !data.rows.length ||
      (pages != null ? page >= pages : total != null && total <= map.size)
    if (over) break
    if (!client.isMock && delayMs > 0) await WG.sleep(delayMs)
  }

  return { items: [...map.values()], total, pages, fetchedPages }
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

function printResult(result, jsonMode, textFormatter) {
  if (jsonMode) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
  } else {
    process.stdout.write(textFormatter(result) + '\n')
  }
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2))
  if (flags.help || !positionals.length || positionals[0] === 'help') {
    process.stdout.write(HELP_TEXT)
    return
  }

  const jsonMode = !!flags.json
  const logProgress = (line) => {
    process.stderr.write(line + '\n')
  }
  const paths = resolvePaths(flags)
  const delayMs = parseIntFlag(flags['delay-ms'], 'delay-ms', 0) ?? 850
  const cmd = positionals[0]
  const sub = positionals[1]

  if (cmd === 'auth') {
    if (sub === 'status') {
      const { cookie, source } = readCookie(flags, paths)
      const hasXsrf = !!getXsrfToken(cookie)
      printResult(
        { ok: true, configured: !!cookie, source, hasXsrfToken: hasXsrf, dataDir: paths.dataDir, outputDir: paths.outputDir },
        jsonMode,
        (r) =>
          r.configured
            ? `已配置 Cookie（来源: ${r.source}，含 XSRF-TOKEN: ${r.hasXsrfToken ? '是' : '否'}）\n数据目录: ${r.dataDir}\n归档目录: ${r.outputDir}`
            : `未配置 Cookie\n数据目录: ${r.dataDir}\n归档目录: ${r.outputDir}`,
      )
      return
    }
    if (sub === 'set') {
      let raw = ''
      if (flags.stdin) {
        raw = await readStdin()
      } else if (flags['cookie-file']) {
        raw = fs.readFileSync(path.resolve(flags['cookie-file']), 'utf8')
      } else {
        throw new UsageError('auth set 需要指定 --cookie-file FILE 或 --stdin')
      }
      const cookie = parseCookieHeader(raw)
      if (!cookie) throw new UsageError('Cookie 内容为空')
      writeSecretFile(paths.cookiePath, cookie + '\n')
      printResult(
        { ok: true, saved: true, path: paths.cookiePath, hasXsrfToken: !!getXsrfToken(cookie) },
        jsonMode,
        (r) => `已保存 Cookie 到 ${r.path}（含 XSRF-TOKEN: ${r.hasXsrfToken ? '是' : '否'}）`,
      )
      return
    }
    if (sub === 'login') {
      const timeoutSec = parseIntFlag(flags['timeout-sec'], 'timeout-sec', 10) ?? 180
      const sessionPath = path.join(paths.dataDir, 'qr-session.json')
      let session
      if (flags.wait) {
        if (!fs.existsSync(sessionPath)) throw new UsageError('找不到待扫码会话，请先运行 auth login --qr-only')
        session = JSON.parse(fs.readFileSync(sessionPath, 'utf8'))
        session.sessionPath = sessionPath
      } else {
        session = await createQrLogin(paths, flags['qr-out'])
      }
      if (flags['qr-only']) {
        printResult(
          { ok: true, status: 'waiting', qrid: session.qrid, qrPath: session.qrPath, sessionPath: session.sessionPath },
          jsonMode,
          (r) => `二维码已生成: ${r.qrPath}\n请用手机微博扫码后运行: node cli.js auth login --wait`,
        )
        return
      }
      const res = await pollQrLogin({
        ...session,
        cookiePath: paths.cookiePath,
        timeoutSec,
        logProgress,
      })
      printResult(
        res,
        jsonMode,
        (r) =>
          `登录成功（${r.nick || r.uid || '已登录'}）\n已保存 Cookie 到 ${r.cookiePath}（含 XSRF-TOKEN: ${r.hasXsrfToken ? '是' : '否'}）`,
      )
      return
    }
    if (sub === 'clear') {
      const existed = fs.existsSync(paths.cookiePath)
      if (existed) fs.unlinkSync(paths.cookiePath)
      for (const f of ['qr-session.json', 'login-qr.png']) {
        const p = path.join(paths.dataDir, f)
        if (fs.existsSync(p)) {
          try {
            fs.unlinkSync(p)
          } catch {}
        }
      }
      printResult(
        { ok: true, cleared: existed, path: paths.cookiePath },
        jsonMode,
        (r) => (r.cleared ? `已清除 ${r.path}` : '本地没有保存 Cookie'),
      )
      return
    }
    throw new UsageError(`未知 auth 子命令: ${sub || '(空)'}`)
  }

  if (cmd === 'favorites') {
    if (sub !== 'list' && sub !== 'download') {
      throw new UsageError(`未知 favorites 子命令: ${sub || '(空)'}（可用: list | download）`)
    }
    const { cookie } = readCookie(flags, paths)
    const client = createApiClient({ cookie, mockFile: flags['mock-file'] })
    const sort = WG.parseSort(flags.sort || 'fav-desc', flags.order)
    const maxPages = parseIntFlag(flags['max-pages'], 'max-pages', 1)
    const limit = parseIntFlag(flags.limit, 'limit', 0)
    const offset = parseIntFlag(flags.offset, 'offset', 0) ?? 0
    const filterTerm = String(flags.filter || '').trim().toLowerCase()
    const mediaOnly = sub === 'download' ? !flags['include-text'] : !!flags['media-only']

    const snap = await fetchAllFavorites({ client, maxPages, delayMs, logProgress })
    let rows = snap.items
    if (filterTerm) rows = rows.filter((x) => x.search.includes(filterTerm))
    if (sub === 'list' && mediaOnly) rows = rows.filter((x) => x.mediaCount > 0)
    rows = WG.sortFavorites(rows, sort.by, sort.order)
    const totalMatched = rows.length
    if (offset > 0) rows = rows.slice(offset)
    if (limit !== null) rows = rows.slice(0, limit)

    if (sub === 'list') {
      printResult(
        {
          ok: true,
          sort: `${sort.by}-${sort.order}`,
          totalFavorites: snap.total,
          fetchedCount: snap.items.length,
          fetchedPages: snap.fetchedPages,
          matchedCount: totalMatched,
          offset,
          limit,
          items: rows.map((x) => ({
            id: x.id,
            mid: x.mid,
            favIndex: x.favIndex,
            author: x.author,
            dateStamp: x.dateStamp,
            createdAt: x.createdAt,
            mediaCount: x.mediaCount,
            text: x.text.slice(0, 120),
          })),
        },
        jsonMode,
        (r) => {
          const lines = [
            `收藏总数: ${r.totalFavorites ?? '未知'} | 已抓: ${r.fetchedCount} 条 (${r.fetchedPages} 页) | 匹配: ${r.matchedCount} 条 | 排序: ${r.sort} | 输出: ${r.items.length} 条`,
          ]
          for (const x of r.items) {
            lines.push(
              `[#${x.favIndex + 1}] ${x.dateStamp} | ${x.id} | ${x.author} | 媒体:${x.mediaCount} | ${x.text.replace(/\s+/g, ' ').slice(0, 60)}`,
            )
          }
          return lines.join('\n')
        },
      )
      return
    }

    // favorites download
    const pack = !flags['no-pack']
    const skipExisting = !flags['no-skip-existing']
    const forceHistory = !!flags['force-history']
    const dryRun = !!flags['dry-run']
    const wantUnfav = !!flags.unfavorite
    if (wantUnfav && !flags['confirm-unfavorite'] && !dryRun) {
      throw new UsageError('取消收藏属于危险操作，必须同时提供 --unfavorite 和 --confirm-unfavorite')
    }

    if (dryRun) {
      printResult(
        {
          ok: true,
          dryRun: true,
          sort: `${sort.by}-${sort.order}`,
          outputDir: paths.outputDir,
          pack,
          skipExisting,
          mediaOnly,
          unfavorite: wantUnfav && !!flags['confirm-unfavorite'],
          plannedCount: rows.length,
          items: rows.map((x) => ({
            id: x.id,
            favIndex: x.favIndex,
            author: x.author,
            dateStamp: x.dateStamp,
            mediaCount: x.mediaCount,
            text: x.text.slice(0, 80),
          })),
        },
        jsonMode,
        (r) => {
          const lines = [
            `[dry-run] 排序: ${r.sort} | 计划处理: ${r.plannedCount} 条 | 输出: ${r.outputDir}`,
          ]
          for (const x of r.items) {
            lines.push(`  [#${x.favIndex + 1}] ${x.dateStamp} | ${x.id} | ${x.author} | 媒体:${x.mediaCount}`)
          }
          return lines.join('\n')
        },
      )
      return
    }

    const stats = {
      done: 0,
      skip: 0,
      textOnly: 0,
      errors: 0,
      removed: 0,
      retained: 0,
      uncertain: 0,
      items: [],
    }
    for (let i = 0; i < rows.length; i++) {
      const entry = rows[i]
      if (i > 0 && !client.isMock && delayMs > 0) await WG.sleep(delayMs)
      logProgress(`处理第 ${i + 1}/${rows.length} 条 · ${entry.id} (${entry.author})`)
      try {
        const posts = await WG.read(entry.id, client.api, forceHistory)
        const post = WG.plan(posts)
        if (mediaOnly && !post.media.length && post.mediaComplete && !post.warnings.length) {
          stats.textOnly++
          stats.items.push({ id: entry.id, status: 'text-only', author: post.author })
          continue
        }
        if (!post.fullTextComplete) throw Error('未能展开全文，已暂停此条')
        const saved = await savePost({
          post,
          outputDir: paths.outputDir,
          pack,
          force: !skipExisting,
          client,
          logProgress,
        })
        let removal = null
        if (wantUnfav && flags['confirm-unfavorite']) {
          if (!saved.skip && saved.verifiedMid) {
            removal = await client.unfavorite(saved.verifiedMid)
            if (removal === 'removed' || removal === 'simulated') stats.removed++
            else if (removal === 'absent') stats.retained++
            else stats.uncertain++
          } else {
            stats.retained++
            removal = 'retained'
          }
        }
        if (!post.mediaComplete) {
          stats.errors++
          stats.items.push({
            id: entry.id,
            status: 'incomplete',
            folder: saved.folder,
            warnings: post.warnings,
            removal,
          })
          continue
        }
        if (saved.skip) stats.skip++
        else stats.done++
        stats.items.push({
          id: entry.id,
          status: saved.skip ? 'skipped' : 'saved',
          folder: saved.folder,
          fallback: saved.fallback,
          warnings: post.warnings,
          removal,
        })
      } catch (err) {
        stats.errors++
        stats.items.push({ id: entry.id, status: 'error', error: err.message })
        logProgress(`失败 ${entry.id}: ${err.message}`)
      }
    }

    printResult(
      {
        ok: stats.errors === 0,
        sort: `${sort.by}-${sort.order}`,
        outputDir: paths.outputDir,
        ...stats,
      },
      jsonMode,
      (r) =>
        `排序: ${r.sort} | 新保存: ${r.done} | 已有: ${r.skip} | 纯文字跳过: ${r.textOnly} | 失败: ${r.errors}` +
        (wantUnfav ? ` | 已取消收藏: ${r.removed} | 保留: ${r.retained} | 待核实: ${r.uncertain}` : '') +
        `\n输出目录: ${r.outputDir}`,
    )
    if (stats.errors > 0) process.exitCode = 1
    return
  }

  if (cmd === 'post') {
    if (sub !== 'read' && sub !== 'download') {
      throw new UsageError(`未知 post 子命令: ${sub || '(空)'}（可用: read | download）`)
    }
    const target = positionals[2]
    if (!target) throw new UsageError(`post ${sub} 需要提供博文 ID 或链接`)
    const id = WG.parseId(target)
    if (!id) throw new UsageError(`无法解析微博 ID: ${target}`)

    const { cookie } = readCookie(flags, paths)
    const client = createApiClient({ cookie, mockFile: flags['mock-file'] })
    const forceHistory = !!flags['force-history']
    const posts = await WG.read(id, client.api, forceHistory)
    const verArg = flags.version || 'auto'
    let picks = []
    if (verArg !== 'auto') {
      if (!/^\d+$/.test(verArg)) throw new UsageError('--version 必须是 auto 或非负整数')
      picks = [Number(verArg)]
    }
    const plan = WG.plan(posts, picks)

    if (sub === 'read') {
      printResult(
        {
          ok: true,
          ...plan,
          media: plan.media.map((m) => ({
            index: m.index,
            type: m.type,
            source: m.source,
            version: m.version,
            candidates: m.candidates.length,
          })),
        },
        jsonMode,
        (p) =>
          `${p.dateStamp} | ${p.postId} | ${p.author}\n媒体: ${p.media.length} 项 | 完整: ${p.mediaComplete ? '是' : '否'} | 全文: ${p.fullTextComplete ? '是' : '否'}\n${p.text}`,
      )
      return
    }

    const pack = !flags['no-pack']
    const skipExisting = !flags['no-skip-existing']
    const dryRun = !!flags['dry-run']
    if (dryRun) {
      printResult(
        {
          ok: true,
          dryRun: true,
          postId: plan.postId,
          author: plan.author,
          dateStamp: plan.dateStamp,
          mediaCount: plan.media.length,
          outputDir: paths.outputDir,
          pack,
        },
        jsonMode,
        (r) => `[dry-run] ${r.dateStamp} | ${r.postId} | ${r.author} | 媒体:${r.mediaCount} | 输出:${r.outputDir}`,
      )
      return
    }
    const saved = await savePost({
      post: plan,
      outputDir: paths.outputDir,
      pack,
      force: !skipExisting,
      client,
      logProgress,
    })
    printResult(
      { ok: plan.mediaComplete, id: plan.postId, skip: saved.skip, folder: saved.folder, fallback: saved.fallback, warnings: plan.warnings },
      jsonMode,
      (r) => `${r.skip ? '已跳过' : '已保存'} ${r.folder}`,
    )
    if (!plan.mediaComplete) process.exitCode = 1
    return
  }

  throw new UsageError(`未知命令: ${cmd}（运行 weibogreen help 查看用法）`)
}

main().catch((err) => {
  const code = err.exitCode || 1
  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify({ ok: false, error: err.message, exitCode: code }, null, 2) + '\n')
  } else {
    process.stderr.write(`错误: ${err.message}\n`)
  }
  process.exitCode = code
})
