const $ = (id) => document.getElementById(id)
function el(tag, text, cls) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (cls) node.className = cls
  return node
}
let seq = 0,
  pending = new Map(),
  entries = new Map(),
  selected = new Set(),
  failed = new Set(),
  over = false,
  page = 1,
  working = false,
  stop = false,
  ready = false,
  current = null,
  choices = new Map(),
  checkTimer
const setStatus = (t) => {
  $('status').textContent = $('status').title = t
}
function log(line, error = false) {
  setStatus(line)
  $('log').prepend(el('div', new Date().toLocaleTimeString() + '  ' + line, error ? 'warn' : ''))
  if (error) $('log').hidden = false
  while ($('log').children.length > 250) $('log').lastChild.remove()
}
function rpc(op, args = {}) {
  return new Promise((resolve, reject) => {
    pending.set(String(++seq), { resolve, reject })
    chrome.webview.postMessage({ op, seq, ...args })
  })
}
chrome.webview.addEventListener('message', ({ data: m }) => {
  if (m.eventName === 'readLink') {
    readLink(m.link)
    return
  }
  if (m.eventName === 'location') {
    $('domain').textContent = m.domain
    if (ready) scheduleCheck()
    return
  }
  if (m.eventName === 'progress') {
    setStatus(m.line)
    return
  }
  if (m.eventName === 'check') {
    if (ready) scheduleCheck()
    return
  }
  let task = pending.get(m.seq)
  if (!task) return
  pending.delete(m.seq)
  m.error ? task.reject(Error(m.error)) : task.resolve(m.value)
})
async function api(kind, id = '0', page = 1) {
  if (working && stop && kind !== 'account') guard()
  let raw = await rpc('api', { kind, id: String(id), page })
  let data = WG.parseAPI(raw)
  if (data.ok === 0 || data.ok === false || data.ok === '0' || data.error)
    throw Error(data.msg || data.message || data.error || '请检查登录状态或博文权限')
  return data
}
function controls() {
  for (let id of [
    'scan',
    'skipExisting',
    'all',
    'refresh',
    'more',
    'batch',
    'retry',
    'read',
    'current',
    'browse',
    'clear',
    'pack',
    'unfav',
    'check',
    'login',
    'sort',
  ])
    $(id).disabled = working
  $('batch').disabled = working || !selected.size
  $('more').disabled = $('all').disabled = working || over
  $('stop').hidden = !working
  $('retry').hidden = !failed.size
  $('save').disabled = working || !current || !current.posts.every((p) => p.full)
  $('history').disabled = $('online').disabled = working || !current
  document.querySelectorAll('.version select,.item input').forEach((x) => (x.disabled = working))
}
function guard() {
  if (stop) throw Error('已停止')
}
async function run(task) {
  if (working) return
  working = true
  stop = false
  controls()
  try {
    await task()
  } catch (e) {
    log(stop ? '任务已停止' : e.message, !stop)
  } finally {
    working = false
    controls()
  }
}
let favTotal = null,
  perPage = 20,
  nextFavIndex = 0
let mode = 'tabRead',
  accountId = '',
  hasFav = false,
  loadingFav = false,
  loginKnown = false,
  sessionVersion = 0
function webBox() {
  return rpc('web', {
    visible: mode === 'tabWeb',
    top: mode === 'tabWeb' ? $('nav').getBoundingClientRect().bottom : 109,
  })
}
async function tab(name) {
  mode = name
  $('shell').classList.toggle('webmode', name === 'tabWeb')
  $('shell').classList.toggle('library', name === 'tabFav')
  for (const t of ['tabWeb', 'tabFav', 'tabRead']) $(t).classList.toggle('chosen', t === name)
  await webBox()
}
function identify(uid, name) {
  if (uid) accountId = uid
  loginKnown = true
  $('account').textContent = name || '已登录'
  $('account').title = name ? '已登录 · ' + name : '已登录'
  $('login').textContent = '微博首页'
}
function resetPrivate() {
  sessionVersion++
  $('unfav').checked = false
  favTotal = null
  if (working) {
    stop = true
    rpc('stop')
  }
  entries.clear()
  selected.clear()
  choices.clear()
  failed.clear()
  current = null
  over = false
  page = 1
  nextFavIndex = 0
  accountId = ''
  hasFav = false
  loginKnown = false
  $('favTotal').textContent = ''
  $('reader').replaceChildren()
  $('link').value = ''
  $('filter').value = ''
  $('log').replaceChildren()
  $('log').hidden = true
  $('account').textContent = '未登录'
  $('login').textContent = '登录微博'
  $('account').title = ''
  setStatus('就绪')
  showList()
  controls()
}
function scheduleCheck(delay = 700) {
  clearTimeout(checkTimer)
  checkTimer = setTimeout(async () => {
    try {
      const state = await api('account')
      if (!state?.ready) {
        scheduleCheck(1800)
        return
      }
      if (!state.main) {
        if (!loginKnown) $('account').textContent = '等待微博验证'
        return
      }
      if (state.uid) {
        if (accountId && accountId !== state.uid) resetPrivate()
        identify(state.uid, state.name)
      } else if (state.visitor) {
        if (loginKnown) resetPrivate()
        $('account').textContent = '未登录'
        $('login').textContent = '登录微博'
        return
      }
      if (!hasFav && !loadingFav) {
        if (working) {
          scheduleCheck()
          return
        }
        loadingFav = true
        try {
          await getPage(true)
        } catch (e) {
          if (!loginKnown) $('account').textContent = '尚未确认账号'
          log(e.message, true)
        } finally {
          loadingFav = false
          controls()
        }
      }
    } catch {
      if (!loginKnown) $('account').textContent = '等待首页加载'
    }
  }, delay)
}
async function navigate(where, q = '') {
  await tab('tabWeb')
  await rpc('navigate', { where, q })
}
async function readLink(link) {
  if (working) return
  const id = WG.parseId(link)
  await tab('tabRead')
  if (!id) {
    log('请先点微博的发布时间进入详情，或直接点网页中的「读取归档」。')
    return
  }
  await run(() => readPost(id))
}
for (let key of ['back', 'forward', 'reload', 'home', 'hot']) $(key).onclick = () => navigate(key)
$('webFav').onclick = () => navigate('favorites')
$('login').onclick = () => navigate('home')
$('go').onclick = () => {
  let q = $('search').value.trim()
  if (!q) return
  if (/weibo\.(com|cn)\//i.test(q) && WG.parseId(q)) readLink(q)
  else navigate('search', q)
}
$('search').onkeydown = (e) => {
  if (e.key === 'Enter') $('go').click()
}
$('tabWeb').onclick = () => tab('tabWeb')
$('tabRead').onclick = () => tab('tabRead')
$('tabFav').onclick = async () => {
  await tab('tabFav')
  if (!working && !loadingFav && !hasFav) await run(() => getPage(true))
}
$('take').onclick = async () => readLink(await rpc('current'))
window.addEventListener('resize', () => {
  if (ready && mode === 'tabWeb') webBox()
})

function currentSort() {
  const value = $('sort')?.value || 'fav-desc'
  return WG.parseSort(value)
}
function filterList() {
  const term = $('filter').value.trim().toLowerCase()
  const filtered = [...entries.values()].filter((x) => x.search.includes(term))
  const s = currentSort()
  return WG.sortFavorites(filtered, s.by, s.order)
}
function counts() {
  const visible = filterList(),
    n = visible.filter((x) => selected.has(x.id)).length
  $('check').checked = !!visible.length && n === visible.length
  $('check').indeterminate = n > 0 && n < visible.length
  $('count').textContent = visible.length + ' 条 · 已选 ' + selected.size
  $('batch').textContent = '下载所选' + (selected.size ? ' (' + selected.size + ')' : '')
  $('batch').disabled = working || !selected.size
}
function showList() {
  const list = $('list'),
    visible = filterList(),
    scroll = list.scrollTop
  list.replaceChildren()
  if (!visible.length)
    list.append(
      el('p', entries.size ? '没有匹配项' : over ? '收藏夹为空' : '登录后点「刷新」加载收藏', 'center'),
    )
  for (const x of visible) {
    const row = el('div', null, 'item' + (current?.id === x.id ? ' active' : ''))
    const check = el('input')
    check.type = 'checkbox'
    check.checked = selected.has(x.id)
    check.disabled = working
    check.onclick = (e) => {
      e.stopPropagation()
      check.checked ? selected.add(x.id) : selected.delete(x.id)
      counts()
    }
    const body = el('div', null, 'grow')
    const meta = x.dateStamp && x.dateStamp !== '未知日期' ? x.dateStamp : ''
    const head = el('div', null, 'row')
    head.append(el('h3', x.author, 'clip grow'))
    if (meta) head.append(el('small', meta))
    body.append(head, el('p', x.text || '图片或视频', 'clip'))
    row.append(check, body)
    if (x.thumb) {
      const img = el('img', null, 'thumb')
      img.loading = 'lazy'
      img.alt = ''
      img.onerror = () => img.remove()
      img.src = x.thumb
      row.append(img)
    }
    if (failed.has(x.id)) row.append(el('small', '失败', 'warn'))
    row.onclick = () =>
      run(async () => {
        await tab('tabRead')
        await readPost(x.id)
      })
    list.append(row)
  }
  counts()
  list.scrollTop = scroll
}
async function getPage(reset = false, quiet = false) {
  const next = reset ? 1 : page,
    version = sessionVersion
  setStatus('正在读取收藏 · 第 ' + next + ' 页')
  let data
  try {
    data = WG.favorites(await api('favorites', '0', next))
  } catch (e) {
    throw Error('收藏加载失败 · ' + e.message)
  }
  if (version !== sessionVersion) return
  if (working) guard()
  if (!loginKnown) identify()
  hasFav = true
  favTotal = data.total
  if (next === 1 && data.rows.length) perPage = data.rows.length
  $('favTotal').textContent = favTotal != null ? ' · ' + favTotal.toLocaleString('zh-CN') : ''
  if (reset) {
    entries.clear()
    selected.clear()
    over = false
    page = 1
    nextFavIndex = 0
    $('filter').value = ''
  }
  const batch = []
  let prev = entries.size
  for (let item of data.rows) {
    const entry = WG.favoriteEntry(item, nextFavIndex++)
    if (!entry) continue
    if (!entries.has(entry.id)) {
      batch.push(entry.id)
      entries.set(entry.id, entry)
    } else {
      const existing = entries.get(entry.id)
      entries.set(entry.id, { ...entry, favIndex: existing.favIndex })
    }
  }
  if (data.rows.length && entries.size === prev && data.rows.some((x) => !+x.deleted))
    throw Error('收藏分页重复或格式异常，已暂停')
  page = next + 1
  over =
    !data.rows.length ||
    (data.pages != null ? next >= data.pages : data.total != null && data.total <= entries.size)
  if (!quiet || over) showList()
  setStatus('已加载 ' + entries.size + ' 条收藏' + (over ? ' · 已到末页' : ''))
  return batch
}
function versionName(v) {
  let t = v.time
  if (/^\d{10,13}$/.test(t)) t = new Date(+t * (String(t).length === 10 ? 1000 : 1)).toLocaleString()
  else if (t && !isNaN(Date.parse(t))) t = new Date(t).toLocaleString()
  return (
    (v.index ? '记录 ' + v.index : '当前版') +
    ' · ' +
    v.n +
    ' 图 / ' +
    v.media.filter((m) => m.type === 'video').length +
    ' 视频' +
    (t ? ' · ' + t : '')
  )
}
function render() {
  let { id, posts } = current,
    picks = choices.get(id) || [],
    plan = WG.plan(posts, picks)
  const reader = $('reader')
  reader.replaceChildren()
  for (const [i, p] of posts.entries()) {
    const box = el('article'),
      head = el('div', null, 'row')
    head.append(el('h2', (i ? '转发原文 · ' : '') + p.author, 'grow'), el('small', p.dateStamp))
    if (p.editCount) head.append(el('span', '已编辑 ' + p.editCount + ' 次', 'tag'))
    box.append(head, el('p', p.text || '（无文字）', 'body'))
    const v = p.versions.find((v) => v.index === plan.posts[i].mediaVersion)
    if (p.scan) {
      const holder = el('div', null, 'version'),
        select = el('select')
      const auto = WG.plan([p]),
        best = p.versions.find((x) => x.index === auto.posts[0].mediaVersion)
      select.append(
        new Option(
          '自动 · ' + versionName(best) + (auto.media.length > best.media.length ? ' + 当前视频' : ''),
          'auto',
        ),
      )
      for (const ver of p.versions) select.append(new Option(versionName(ver), ver.index))
      select.value = picks[i] ?? 'auto'
      select.onchange = () => {
        picks[i] = select.value === 'auto' ? null : +select.value
        choices.set(id, picks)
        render()
      }
      holder.append(el('strong', '归档媒体版本'), select)
      if (v.index) holder.append(el('p', '将保留最新正文，配图取自记录 ' + v.index + '。', 'muted'))
      if (v.index && v.text && v.text !== p.text)
        holder.append(el('p', '当时的文字' + (v.truncated ? '（摘要）' : '') + ' · ' + v.text, 'body'))
      box.append(holder)
    }
    const grid = el('div', null, 'grid')
    for (const m of plan.media.filter((m) => m.postId === p.postId)) {
      if (m.type === 'image') {
        const img = el('img')
        img.alt = '点击查看大图'
        img.loading = 'lazy'
        img.referrerPolicy = 'origin'
        let j = 0
        img.onerror = () => {
          if (++j < m.candidates.length) img.src = m.candidates[j]
          else img.alt = '预览不可用'
        }
        img.src = m.candidates[0]
        img.onclick = () => {
          $('large').src = img.src
          $('zoom').showModal()
        }
        grid.append(img)
      } else
        grid.append(
          el(
            'span',
            m.source === 'pic-video'
              ? '▶ 动态照片'
              : m.version !== v.index
                ? '▶ 当前版视频'
                : '▶ 视频',
            'tag',
          ),
        )
    }
    box.append(grid)
    reader.append(box)
  }
  for (let w of plan.warnings) reader.append(el('p', w, 'warn'))
  $('save').textContent = plan.media.length ? '下载这条 · ' + plan.media.length + ' 项' : '保存正文'
  controls()
}
async function readPost(id, force = false) {
  if (!id) throw Error('请输入微博详情链接或博文 ID')
  setStatus('正在读取正文和媒体…')
  current = null
  controls()
  $('reader').replaceChildren(el('p', '读取中…', 'center'))
  try {
    const posts = await WG.read(id, api, force)
    guard()
    id = posts[0].postId
    current = { id, posts, force }
    const prior = choices.get(id)
    if (prior && prior.some((n, i) => n != null && !posts[i]?.versions.some((v) => v.index === n)))
      choices.delete(id)
    $('link').value = WG.plan(posts).sourceUrl
    render()
    showList()
    $('reader').scrollTop = 0
    setStatus('已读取 · ' + posts[0].author)
  } catch (e) {
    $('reader').replaceChildren(el('p', e.message, 'warn'))
    throw e
  }
}
// Removing favorites while paging shifts the remaining rows. Snapshot IDs first in that mode.
async function* scanPages() {
  let first = true
  do {
    guard()
    const ids = await getPage(first, true)
    guard()
    if (first) showList()
    first = false
    yield* ids
    if (!over) await WG.sleep(950)
  } while (!over)
}
async function scanMedia() {
  const remove = $('unfav').checked
  const sort = currentSort()
  const needsSnapshot = remove || !(sort.by === 'fav' && sort.order === 'desc')
  if (!(await rpc('confirmScan', { remove }))) return
  let ids = scanPages()
  if (needsSnapshot) {
    const snapshot = []
    try {
      for await (const id of ids) snapshot.push(id)
    } finally {
      showList()
    }
    if (!snapshot.length) {
      log('没有可下载的收藏')
      return
    }
    if (!(sort.by === 'fav' && sort.order === 'desc')) {
      const items = snapshot.map((id) => entries.get(id) || { id, favIndex: 0 })
      ids = WG.sortFavorites(items, sort.by, sort.order).map((x) => x.id)
    } else {
      ids = snapshot
    }
  }
  return download(ids, false, true)
}
async function download(ids, single = false, mediaOnly = false) {
  let visited = 0,
    textOnly = 0
  let done = 0,
    skip = 0,
    errors = 0,
    notes = 0,
    removed = 0,
    retained = 0,
    uncertain = 0
  const remove = $('unfav').checked
  $('unfav').checked = false
  if (remove && !(await rpc('confirmRemoval', { ids, uid: accountId }))) {
    log('已取消本次任务，收藏未改动')
    return
  }
  try {
    for await (const id of ids) {
      guard()
      if (visited) await WG.sleep(850)
      guard()
      visited++
      setStatus('检查第 ' + visited + ' / ' + (ids.length ?? favTotal ?? '…') + ' 条')
      try {
        const posts = single ? current.posts : await WG.read(id, api, choices.has(id))
        guard()
        let post = WG.plan(posts, choices.get(id))
        if (mediaOnly && !post.media.length && post.mediaComplete && !post.warnings.length) {
          textOnly++
          failed.delete(id)
          continue
        }
        if (!post.fullTextComplete) throw Error('未能展开全文，已暂停此条。请重新登录后重试')
        const result = await rpc('save', {
          post,
          pack: $('pack').checked,
          force: !$('skipExisting').checked,
          remove: remove && post.favoriteId === id,
        })
        if (remove) {
          const code = result.removal
          if (code === 'removed' || code === 'absent') {
            if (code === 'removed') removed++
            else retained++
            let inList = entries.delete(id)
            selected.delete(id)
            if (inList && !over) page = Math.max(1, Math.floor(entries.size / perPage) + 1)
            if (favTotal != null && (inList || code === 'removed')) {
              favTotal = Math.max(0, favTotal - 1)
              $('favTotal').textContent = ' · ' + favTotal.toLocaleString('zh-CN')
            }
            log(id + (code === 'removed' ? ' · 已取消收藏' : ' · 当前未收藏'))
          } else if (code) {
            uncertain++
            const reasons = {
              account: '登录状态发生变化或验证信息不可用',
              check: '无法核实收藏状态',
              rejected: '微博未接受请求',
              unknown: '未能确认结果，请在网页收藏中刷新查看',
            }
            log(id + ' · 文件已保存，取消收藏未确认 · ' + (reasons[code] || reasons.unknown), true)
          } else {
            retained++
            log(id + ' · ' + (result.skip ? '已有归档' : '存在警告或缺失项') + '，已保留收藏')
          }
        }
        if (!post.mediaComplete)
          throw Error('已保存可用内容到 ' + result.folder + '，仍有缺失项。' + post.warnings.join('，'))
        result.skip ? skip++ : done++
        failed.delete(id)
        const history = post.posts
          .filter((p) => p.mediaVersion)
          .map((p) => p.author + ' 使用记录 ' + p.mediaVersion)
        const info = [...history, ...post.warnings]
        if (result.fallback) info.push(result.fallback + ' 项使用备用源')
        if (info.length) notes++
        log(
          (result.skip ? '已跳过 ' : '已保存 ') +
            result.folder +
            (info.length ? ' · ' + info.join('，') : ''),
          !!post.warnings.length,
        )
      } catch (e) {
        guard()
        failed.add(id)
        errors++
        log(id + ' · ' + e.message, true)
      }
    }
  } finally {
    if (remove) await rpc('finishRemoval')
    showList()
  }
  const summary = remove
    ? ' · 已取消收藏 ' + removed + ' 条 · 未操作 ' + retained + ' 条 · 待核实 ' + uncertain + ' 条'
    : notes
      ? ' · ' + notes + ' 条有版本或来源说明，见任务记录'
      : ''
  log(
    '新保存 ' +
      done +
      ' 条 · 已有 ' +
      skip +
      ' 条 · 失败 ' +
      errors +
      ' 条' +
      (mediaOnly ? ' · 跳过纯文字 ' + textOnly + ' 条' : '') +
      summary,
    !!uncertain,
  )
  return { done, skip, errors, visited, textOnly }
}
for (let op of ['clear', 'open', 'about'])
  $(op).onclick = async () => {
    try {
      let confirmed = await rpc(op)
      if (confirmed && op === 'clear') {
        resetPrivate()
        await tab('tabWeb')
        scheduleCheck()
      }
    } catch (e) {
      log(e.message, true)
    }
  }
$('read').onclick = () => run(() => readPost(WG.parseId($('link').value)))
$('link').onkeydown = (e) => {
  if (e.key === 'Enter') $('read').click()
}
$('current').onclick = () => run(async () => readPost(WG.parseId(await rpc('current'))))
$('history').onclick = () => run(() => readPost(current.id, true))
$('online').onclick = () =>
  run(async () => {
    await tab('tabWeb')
    await rpc('online', { link: WG.plan(current.posts).sourceUrl })
  })
$('refresh').onclick = () => run(() => getPage(true))
$('more').onclick = () => run(() => getPage())
$('all').onclick = () =>
  run(async () => {
    try {
      while (!over) {
        guard()
        await getPage(false, true)
        if (!over) await WG.sleep(950)
      }
    } finally {
      showList()
    }
  })
$('filter').oninput = showList
$('sort').onchange = showList
$('check').onchange = () => {
  for (let x of filterList()) $('check').checked ? selected.add(x.id) : selected.delete(x.id)
  showList()
}
$('save').onclick = () => run(() => download([current.id], true))
$('scan').onclick = () => run(scanMedia)
$('batch').onclick = () =>
  run(() => {
    const sort = currentSort()
    const items = [...selected].map((id) => entries.get(id) || { id, favIndex: 0 })
    const ordered = WG.sortFavorites(items, sort.by, sort.order).map((x) => x.id)
    return download(ordered)
  })
$('retry').onclick = () => run(() => download([...failed]))
$('stop').onclick = () => {
  stop = true
  rpc('stop')
  setStatus('正在停止…')
}
$('zoom').onclick = () => $('zoom').close()
$('logs').onclick = () => ($('log').hidden = !$('log').hidden)
$('pack').onchange = () =>
  ($('hint').textContent = $('pack').checked
    ? '每条一个文件夹，含媒体和 post.json'
    : '媒体与 metadata 分开保存')
function pathLabel(path) {
  $('path').textContent = $('path').title = path
}
$('browse').onclick = () => run(async () => pathLabel(await rpc('browse')))
async function init() {
  let cfg = await rpc('init')
  pathLabel(cfg.root)
  $('pack').onchange()
  showList()
  controls()
  if (cfg.test || cfg.live) {
    await testApp(cfg.live)
    return
  }
  ready = true
  await tab('tabWeb')
  scheduleCheck(1200)
}
init().catch((e) => log(e.message, true))
async function testApp(live) {
  const tell = (line) => rpc('testlog', { line: String(line) })
  try {
    await tell('bridge ok')
    if (live) {
      for (let i = 0; i < 30; i++) {
        await WG.sleep(1000)
        const state = await api('account')
        if (state?.ready) {
          await tell('public page loaded')
          break
        }
      }
      const id = 'RvRWKw8jD'
      const ps = await WG.read(id, api),
        p = WG.plan(ps)
      if (
        !p.fullTextComplete ||
        !p.posts[0].mediaVersion ||
        !p.media.some((m) => m.type === 'video' && m.version === 0) ||
        !p.media.some((m) => m.type === 'image' && m.version > 0)
      )
        throw Error('公开样本已变化，或未读到完整记录')
      current = { id, posts: ps }
      $('link').value = p.sourceUrl
      $('account').textContent = '公开访问'
      render()
      $('reader').scrollTop = $('reader').scrollHeight
      for (let i = 0; i < 15 && !document.querySelector('#reader img')?.naturalWidth; i++)
        await WG.sleep(500)
      await rpc('capture')
      let width = document.querySelector('#reader img')?.naturalWidth
      if (!width) throw Error('图片预览未通过')
      await tell(JSON.stringify({ id, chars: p.text.length, width, versions: p.posts[0].versions }))
      await tell(JSON.stringify(await rpc('save', { post: p, pack: true })))
      await tell('LIVE PASS')
      return
    }
    const user = { screen_name: '测试/作者', idstr: '123456' },
      id = 'Abc123456',
      pic = (url) => ({ original: { url: 'https://test.sinaimg.cn/' + url } })
    const demo = async (k, id, page) =>
      ({
        show: {
          user,
          mid: '12345678900000001',
          mblogid: 'Abc123456',
          isLongText: true,
          text_raw: '短',
          edit_count: 2,
          pic_infos: { a: pic('small') },
        },
        longtext: { data: { longTextContent: '完整文字\n第二行🌿' } },
        editHistory: {
          total: 2,
          statuses: [
            page === 1
              ? {
                  user,
                  pic_ids: ['z', 'a'],
                  pic_infos: {
                    a: pic('second'),
                    z: { ...pic('good'), largest: { url: 'https://test.sinaimg.cn/bad' } },
                  },
                }
              : { user, text_raw: '旧版' },
          ],
        },
      })[k]
    const original = api
    api = async (k, x, n) => {
      if (k === 'favorites')
        return {
          data: {
            status:
              n === 1
                ? [
                    await demo('show'),
                    { user, mid: '12345678900000002', mblogid: 'Bare12345', text_raw: '只有文字' },
                  ]
                : [],
            total_number: 2,
          },
          total_page: 1,
        }
      if (k === 'show' && x === 'Bare12345')
        return { user, mid: '12345678900000002', mblogid: x, text_raw: '只有文字' }
      return demo(k, x, n)
    }
    await tab('tabFav')
    await getPage(true)
    $('check').click()
    if (selected.size !== 2 || !over) throw Error('收藏选择异常')
    await download([...selected])
    if (failed.size) throw Error('批量下载失败')
    api = async (k, x, n) => {
      if (k === 'favorites')
        return {
          data: {
            status:
              n === 1
                ? [await demo('show')]
                : [
                    await demo('show'),
                    { user, mid: '12345678900000002', mblogid: 'Bare12345', text_raw: '只有文字' },
                  ],
            total_number: 2,
          },
          total_page: 2,
        }
      if (k === 'show' && x === 'Bare12345')
        return { user, mid: '12345678900000002', mblogid: x, text_raw: '只有文字' }
      return demo(k, x, n)
    }
    const scanResult = await scanMedia()
    if (
      scanResult.visited !== 2 ||
      scanResult.textOnly !== 1 ||
      scanResult.skip !== 1 ||
      scanResult.errors
    )
      throw Error('分页扫描或去重失败')
    await tell('SCAN PASS')
    api = original
    await tab('tabRead')
    const posts = await WG.read(id, demo)
    current = { id, posts }
    render()
    await WG.sleep(450)
    await rpc('capture')
    const plan = () => WG.plan(posts)
    if (
      plan().media.length !== 2 ||
      plan().text !== '完整文字\n第二行🌿' ||
      plan().posts[0].mediaVersion !== 1
    )
      throw Error('选版或长文错误')
    const save = async (post, pack = true) => rpc('save', { post, pack })
    let first = await save(plan())
    await tell(JSON.stringify(first))
    if (!(await save(plan())).skip) throw Error('重复保存')
    const force = await rpc('save', { post: plan(), pack: true, force: true })
    if (force.skip || force.folder === first.folder) throw Error('另存失败')
    await tell(JSON.stringify(await save(plan(), false)))
    await tell(JSON.stringify(await save(WG.plan(posts, [0]))))
    let p = plan()
    p.fullTextComplete = false
    try {
      await save(p)
      throw Error('摘要被保存')
    } catch (e) {
      if (!e.message.includes('正文未完整')) throw e
    }
    let fail = plan()
    fail.media[1].candidates = ['https://test.sinaimg.cn/bad']
    fail.media.push({ ...fail.media[1], index: 3, candidates: ['https://test.sinaimg.cn/afterFailure'] })
    try {
      await save(fail)
      throw Error('错误标记成功')
    } catch (e) {
      if (!e.message.includes('第 02 项下载失败')) throw e
    }
    try {
      await save(fail)
      throw Error('错误标记成功')
    } catch (e) {
      if (!e.message.includes('第 02 项下载失败')) throw e
    }
    if ($('unfav').checked) throw Error('取消收藏默认设置异常')
    const fresh = plan()
    fresh.posts[0].text = fresh.text += ' ' + Date.now()
    fresh.posts.push({ ...fresh.posts[0], id: '11111222223333336', postId: 'Other1234' })
    fresh.postId = 'Other1234'
    const pretend = () => rpc('confirmRemoval', { ids: [fresh.favoriteId], uid: '100001' })
    const write = (post) => rpc('save', { post, pack: true, remove: true })
    await pretend()
    const simulated = await write(fresh)
    if (simulated.removal !== 'simulated:12345678900000001') throw Error('未使用收藏的转发外层编号')
    await pretend()
    if ((await write(fresh)).removal) throw Error('跳过已有文件时不应取消收藏')
    await pretend()
    if ((await write({ ...fresh, warnings: ['记录不完整'] })).removal)
      throw Error('有警告时不应取消收藏')
    await pretend()
    if ((await write({ ...fresh, mediaComplete: false })).removal) throw Error('媒体缺失时不应取消收藏')
    await rpc('finishRemoval')
    await tell('REMOVAL GUARDS PASS')
    await tell('SELF PASS')
  } catch (e) {
    await tell('FAIL ' + e.message + ' ' + e.stack)
  } finally {
    await rpc('exitTest')
  }
}
