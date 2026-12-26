'use strict'
// Ported from Nokia-fan/weibo-favorites-downloader, MIT.
const WG = (() => {
  const values = (x) => Object.values(x || {}),
    sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const mid = (s) => String(s?.mid || s?.idstr || s?.id || s?.mblogid || ''),
    bid = (s) => String(s.mblogid || mid(s))
  function parseId(input) {
    const s = input.trim()
    if (/^[a-zA-Z0-9]{6,24}$/.test(s)) return s
    return s.match(
      /(?:^|https?:\/\/)(?:(?:www|m)\.)?weibo\.(?:com|cn)\/(?:(?:u\/)?\d+|detail|status)\/([a-z0-9]{6,24})(?![a-z0-9])/i,
    )?.[1]
  }
  function url(v) {
    if (typeof v !== 'string') return ''
    try {
      const u = new URL(v.startsWith('//') ? 'https:' + v : v)
      if (
        !/^https?:$/.test(u.protocol) ||
        !/(^|\.)(sinaimg\.cn|weibocdn\.com|weibocdn\.cn|weibo\.com|weibo\.cn|sinajs\.cn|sina\.com\.cn)$/i.test(
          u.hostname,
        ) ||
        u.username ||
        u.password ||
        u.port
      )
        return ''
      u.protocol = 'https:'
      return u.href
    } catch {
      return ''
    }
  }
  function extract(s) {
    let media = [],
      missing = 0
    function add(type, source, choices, id) {
      let candidates = [...new Set(choices.map((x) => url(x?.url || x)).filter(Boolean))]
      if (!candidates.length) {
        missing++
        return
      }
      let prior = media.find(
        (m) =>
          m.type === type &&
          ((id && m.id === String(id)) || m.candidates.some((x) => candidates.includes(x))),
      )
      if (prior) {
        prior.candidates = [...new Set([...prior.candidates, ...candidates])]
        return
      }
      media.push({ type, source, id: String(id || ''), candidates })
    }
    function picture(p, source, key) {
      if (!p) {
        missing++
        return
      }
      const variants = [p.largest, p.original, p.mw2000, p.large, p.pic_big].filter((v) =>
        url(v?.url || v),
      )
      const area = (v) => (+v?.width || 0) * (+v?.height || 0)
      variants.sort((a, b) => area(b) - area(a))
      add('image', source, [...variants, p.url, p.bmiddle, p.thumbnail], p.pid || p.pic_id || key)
      if (p.video) add('video', 'pic-video', [p.video], p.pid || key)
    }
    function video(v, source) {
      v = v || {}
      const plays = values(v.playback_list)
        .map((i) => i.play_info || i)
        .filter((i) => !/(m3u8|\.mpd)/i.test(i.url))
      const score = (i) => Number(i.bitrate || 0) + (i.width || 0) * (i.height || 0)
      add(
        'video',
        source,
        [
          ...plays.sort((a, b) => score(b) - score(a)),
          v.stream_url_hd,
          v.mp4_hd_url,
          v.stream_url,
          v.mp4_sd_url,
        ],
        v.object_id,
      )
    }
    const pics = s.pic_infos || {},
      ids = [...new Set([...(s.pic_ids || []), ...Object.keys(pics)])]
    for (const id of ids) picture(pics[id], 'pic', id)
    if (!ids.length) for (const p of values(s.pics)) picture(p, 'pic')
    for (const item of values(s.mix_media_info?.items)) {
      if (item.type === 'pic') picture(item.data, 'mix-pic')
      if (item.type === 'video') video(item.data?.media_info || item.data, 'mix-video')
    }
    const v = s.page_info?.media_info
    if (v) {
      video(v, 'page-video')
      if (v.pic_info) picture(v.pic_info, 'page-cover')
    }
    const n = media.filter((x) => x.type === 'image' && x.source !== 'page-cover').length
    missing = Math.max(missing, (+s.pic_num || 0) - n)
    return { media, missing, n }
  }
  function favorites(data) {
    const d = data?.data
    const rows = [d?.status, d?.statuses, d?.list, d, data?.statuses, data?.favorites].find(
      Array.isArray,
    )
    if (!rows) throw Error('微博的收藏数据格式暂不支持，请点「网页收藏」查看')
    const total = Number(d?.total_number ?? data.total_number ?? data.total)
    const pages = Number(data.total_page ?? d?.total_page)
    return { rows, total: total >= 0 ? total : null, pages: pages >= 0 ? pages : null }
  }
  function parseAPI(body) {
    return JSON.parse(body, (key, v, ctx) =>
      typeof v === 'number' && !Number.isSafeInteger(v) && ctx?.source && /^-?\d+$/.test(ctx.source)
        ? ctx.source
        : v,
    )
  }
  function plain(html) {
    return String(html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<img\b[^>]*\balt=["']([^"']*)["'][^>]*>/gi, '$1')
      .replace(/<[^>]*>/g, '')
      .replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (_, c) =>
        c.startsWith('#')
          ? String.fromCodePoint(Number(c.slice(1).replace(/^x/i, '0x')))
          : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[c],
      )
  }
  const raw = (s) => s.longTextContent_raw || s.longTextContent || s.text_raw || plain(s.text)
  function stamp(v) {
    let d = new Date(v ?? NaN)
    return isNaN(d)
      ? '未知日期'
      : d.getFullYear() +
          String(d.getMonth() + 1).padStart(2, '0') +
          String(d.getDate()).padStart(2, '0')
  }
  function version(s, index) {
    let info = extract(s),
      pixels = 0
    for (const p of values(s.pic_infos)) {
      pixels += Math.max(
        ...[p.largest, p.original, p.large, p.mw2000, p].map((x) => (x?.width || 0) * (x?.height || 0)),
      )
    }
    return {
      ...info,
      pixels,
      index,
      time: s.edit_at || s.edit_time || s.created_at || '',
      text: raw(s),
      truncated: !!s.isLongText && !s.longTextContent_raw && !s.longTextContent,
    }
  }
  function prefer(a, b) {
    // Keep the newest in API order when visible quality is equal.
    for (const k of ['n', 'videos', 'pixels', 'quality']) {
      const score = (v) =>
        k === 'videos'
          ? v.media.filter((x) => x.type === 'video').length
          : k === 'quality'
            ? v.media.filter((x) => x.candidates.some((u) => /\/(large|original|largest)\//.test(u)))
                .length
            : v[k]
      if (score(a) !== score(b)) return score(a) > score(b) ? a : b
    }
    return a
  }
  async function inspect(s, api, force) {
    const id = mid(s),
      warnings = [],
      versions = [version(s, 0)]
    let text = raw(s),
      full = !versions[0].truncated,
      longData = null
    if (!full) {
      try {
        longData = (await api('longtext', s.associate_status_id || id)).data
        let t = longData?.longTextContent_raw || longData?.longTextContent
        if (!t) throw Error('未返回正文')
        text = t
        full = true
      } catch (e) {
        warnings.push('长文未展开，' + e.message)
      }
    }
    const scan = !!(
      +s.edit_count ||
      +s.edit_at ||
      s.is_edited ||
      force ||
      versions[0].missing ||
      /已处理|已编辑/.test([s.title?.text, s.edit_config?.title, s.pic_status_text].join(' ')) ||
      values(s.pic_infos).some((p) => +p?.pic_status > 0 || (!p?.largest && !p?.original))
    )
    if (scan) {
      try {
        let count = 0,
          seen = new Set()
        for (let page = 1; ; page++) {
          let r = await api('editHistory', id, page),
            arr = r.statuses || r.data?.statuses
          if (!Array.isArray(arr)) throw Error('无可用记录')
          if (!arr.length) {
            if (count < Number(r.total || s.edit_count || 0)) throw Error('部分记录不可见')
            break
          }
          const sig = JSON.stringify(arr)
          if (seen.has(sig) || page > 100) throw Error('分页异常')
          seen.add(sig)
          for (const old of arr) {
            count++
            if (
              !old ||
              +old.deleted ||
              (old.user?.idstr && s.user?.idstr && old.user.idstr !== s.user.idstr)
            )
              continue
            versions.push(version(old, count))
          }
          if (count >= Number(r.total ?? r.data?.total ?? (+s.edit_count ? +s.edit_count + 1 : count)))
            break
        }
      } catch (e) {
        warnings.push('编辑记录未完整取得，' + e.message)
      }
    }
    const u = s.user || {}
    return {
      id,
      postId: bid(s),
      author: u.screen_name || u.name || '未知作者',
      authorId: String(u.idstr || u.id || ''),
      createdAt: s.created_at || '',
      dateStamp: stamp(s.created_at),
      text,
      full,
      tags: longData?.topic_struct || s.topic_struct || [],
      links: values(longData?.url_struct || s.url_struct).map(({ short_url, long_url, url_title }) => ({
        short_url,
        long_url,
        url_title,
      })),
      editCount: +s.edit_count || 0,
      scan,
      versions,
      warnings,
    }
  }
  async function read(id, api, force = false) {
    let s = await api('show', id)
    if (!mid(s) && s?.data) s = s.data
    if (!s || !mid(s) || +s.deleted || !s.user) throw Error('博文不可见或需要登录')
    let posts = [await inspect(s, api, force)]
    if (s.retweeted_status) {
      if (+s.retweeted_status.deleted || !s.retweeted_status.user)
        posts[0].warnings.push('转发原文不可见')
      else posts.push(await inspect(s.retweeted_status, api, force))
    }
    return posts
  }
  function plan(posts, picks = []) {
    let media = [],
      warnings = []
    const parts = posts.map((p, i) => {
      const { versions, ...details } = p
      const selected =
        picks[i] == null ? versions.reduce(prefer) : versions.find((x) => x.index === picks[i])
      if (!selected) throw Error('手选的编辑记录已变化，请重新选择版本')
      warnings.push(...p.warnings)
      if (selected.missing) warnings.push(p.author + ' 有 ' + selected.missing + ' 项媒体未提供可用地址')
      function append(m, version) {
        if (
          !media.some(
            (v) =>
              v.type === m.type &&
              ((v.id && v.id === m.id) || v.candidates.some((u) => m.candidates.includes(u))),
          )
        )
          media.push({ ...m, index: media.length + 1, postId: p.postId, version })
      }
      for (const m of selected.media) append(m, selected.index)
      if (selected.index && picks[i] == null)
        for (const m of versions[0].media) {
          if (m.type === 'video' && m.source !== 'pic-video') append(m, 0)
        }
      return {
        ...details,
        mediaVersion: selected.index,
        mediaVersionTime: selected.time,
        mediaVersionText: selected.index ? selected.text : p.text,
        mediaVersionTextMayBeShort: selected.index ? selected.truncated : !p.full,
        versions: versions.map((v) => ({
          index: v.index,
          time: v.time,
          images: v.n,
          items: v.media.length,
          missing: v.missing,
        })),
      }
    })
    const a = parts.at(-1)
    return {
      schema: 1,
      mediaComplete: parts.every((p) => !p.versions.find((v) => v.index === p.mediaVersion).missing),
      favoriteId: parts[0].postId,
      postId: a.postId,
      author: a.author,
      authorId: a.authorId,
      tags: a.tags,
      dateStamp: a.dateStamp,
      createdAt: a.createdAt,
      text: parts.map((p) => p.text).join('\n\n//@' + a.author + '：'),
      fullTextComplete: parts.every((p) => p.full),
      sourceUrl: 'https://weibo.com/' + parts[0].authorId + '/' + parts[0].postId,
      posts: parts,
      warnings,
      media,
      capturedAt: new Date().toISOString(),
    }
  }
  return { favorites, parseId, url, extract, read, plan, raw, mid, bid, sleep, plain, parseAPI }
})()
if (typeof module !== 'undefined') module.exports = WG
