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
      missing = 0,
      missingIds = []
    function add(type, source, choices, id, extra = {}) {
      let candidates = [...new Set(choices.map((x) => url(x?.url || x)).filter(Boolean))]
      if (!candidates.length) {
        missing++
        if (id && type === 'image') missingIds.push(String(id))
        return
      }
      let prior = media.find(
        (m) =>
          m.type === type &&
          ((id && m.id === String(id)) || m.candidates.some((x) => candidates.includes(x))),
      )
      if (prior) {
        prior.candidates = [...new Set([...prior.candidates, ...candidates])]
        if (extra.blocked === false) prior.blocked = false
        return
      }
      media.push({ type, source, id: String(id || ''), candidates, ...extra })
    }
    function picture(p, source, key) {
      if (!p) {
        missing++
        if (key) missingIds.push(String(key))
        return
      }
      const variants = [p.largest, p.original, p.mw2000, p.large, p.pic_big].filter((v) =>
        url(v?.url || v),
      )
      const area = (v) => (+v?.width || 0) * (+v?.height || 0)
      variants.sort((a, b) => area(b) - area(a))
      const blocked = +p.pic_status > 0
      add(
        'image',
        source,
        [...variants, p.url, p.bmiddle, p.thumbnail],
        p.pid || p.pic_id || key,
        blocked ? { blocked: true } : { blocked: false },
      )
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
    return { media, missing, n, picIds: ids, missingIds: [...new Set(missingIds)] }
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
  function parseTimeMs(v) {
    if (v == null || v === '') return null
    if (typeof v === 'number') {
      if (!Number.isFinite(v) || v <= 0) return null
      return v < 1e12 ? v * 1000 : v
    }
    const s = String(v).trim()
    if (!s) return null
    if (/^\d{10,13}$/.test(s)) return Number(s) * (s.length === 10 ? 1000 : 1)
    const d = Date.parse(s)
    return Number.isNaN(d) ? null : d
  }
  function stamp(v) {
    let ms = parseTimeMs(v)
    if (ms == null) return '未知日期'
    let d = new Date(ms)
    return (
      d.getFullYear() +
      String(d.getMonth() + 1).padStart(2, '0') +
      String(d.getDate()).padStart(2, '0')
    )
  }
  const SORT_OPTIONS = [
    { value: 'fav-desc', by: 'fav', order: 'desc', label: '收藏顺序 · 最新优先' },
    { value: 'fav-asc', by: 'fav', order: 'asc', label: '收藏顺序 · 最早优先' },
    { value: 'publish-desc', by: 'publish', order: 'desc', label: '发布时间 · 最新优先' },
    { value: 'publish-asc', by: 'publish', order: 'asc', label: '发布时间 · 最早优先' },
    { value: 'author-asc', by: 'author', order: 'asc', label: '作者 · A→Z' },
    { value: 'author-desc', by: 'author', order: 'desc', label: '作者 · Z→A' },
    { value: 'media-desc', by: 'media', order: 'desc', label: '媒体数 · 最多优先' },
    { value: 'media-asc', by: 'media', order: 'asc', label: '媒体数 · 最少优先' },
    { value: 'id-desc', by: 'id', order: 'desc', label: '博文 ID · 最大优先' },
    { value: 'id-asc', by: 'id', order: 'asc', label: '博文 ID · 最小优先' },
  ]
  function parseSort(value, order) {
    if (order === 'asc' || order === 'desc') {
      const by = ['fav', 'publish', 'author', 'media', 'id'].includes(value) ? value : 'fav'
      return { by, order }
    }
    const raw = String(value || 'fav-desc').trim().toLowerCase()
    const m = raw.match(/^(fav|publish|author|media|id)[-_](asc|desc)$/)
    if (m) return { by: m[1], order: m[2] }
    if (raw === 'reverse' || raw === 'oldest') return { by: 'fav', order: 'asc' }
    return { by: 'fav', order: 'desc' }
  }
  function compareBigIntStr(a, b) {
    const sa = String(a || '').trim(),
      sb = String(b || '').trim()
    const da = /^\d+$/.test(sa),
      db = /^\d+$/.test(sb)
    if (da && db) {
      const ba = BigInt(sa),
        bb = BigInt(sb)
      return ba < bb ? -1 : ba > bb ? 1 : 0
    }
    if (da !== db) return da ? -1 : 1
    return sa.localeCompare(sb)
  }
  function favoriteEntry(item, favIndex = 0) {
    const s = item?.status || item || {}
    const id = bid(s)
    if (!id || +s.deleted) return null
    const author = s.user?.screen_name || s.user?.name || '未知作者'
    const text = raw(s)
    const pic = Object.values(s.pic_infos || s.retweeted_status?.pic_infos || {})[0]
    const createdAt = s.created_at || ''
    const createdMs = parseTimeMs(createdAt)
    const primaryMedia = extract(s).media
    const rtMedia = s.retweeted_status && !+s.retweeted_status.deleted ? extract(s.retweeted_status).media : []
    return {
      id,
      mid: mid(s),
      author,
      authorId: String(s.user?.idstr || s.user?.id || ''),
      text,
      createdAt,
      createdMs,
      dateStamp: stamp(createdAt),
      mediaCount: primaryMedia.length + rtMedia.length,
      favIndex,
      thumb: url(pic?.thumbnail?.url || pic?.bmiddle?.url || s.page_info?.page_pic?.url),
      search: (author + ' ' + text + ' ' + id).toLowerCase(),
    }
  }
  function sortFavorites(items, sortBy = 'fav', order) {
    const parsed = parseSort(sortBy, order)
    const by = parsed.by,
      dir = parsed.order === 'asc' ? 1 : -1
    const copy = Array.from(items || [])
    copy.sort((a, b) => {
      let cmp = 0
      if (by === 'fav') {
        const ai = Number.isFinite(a?.favIndex) ? a.favIndex : 0
        const bi = Number.isFinite(b?.favIndex) ? b.favIndex : 0
        // favIndex=0 is the newest favorite from page 1.
        // desc (newest first): smaller favIndex comes first.
        // asc (oldest first): larger favIndex comes first.
        return ai === bi ? 0 : (ai - bi) * -dir
      } else if (by === 'publish') {
        const am = a?.createdMs ?? parseTimeMs(a?.createdAt)
        const bm = b?.createdMs ?? parseTimeMs(b?.createdAt)
        if (am == null && bm == null) cmp = 0
        else if (am == null) return 1
        else if (bm == null) return -1
        else cmp = (am - bm) * dir
      } else if (by === 'author') {
        cmp = String(a?.author || '').localeCompare(String(b?.author || ''), 'zh-CN') * dir
      } else if (by === 'media') {
        cmp = ((Number(a?.mediaCount) || 0) - (Number(b?.mediaCount) || 0)) * dir
      } else if (by === 'id') {
        cmp = compareBigIntStr(a?.mid || a?.id, b?.mid || b?.id) * dir
      }
      if (cmp !== 0) return cmp
      const ai = Number.isFinite(a?.favIndex) ? a.favIndex : 0
      const bi = Number.isFinite(b?.favIndex) ? b.favIndex : 0
      return ai - bi
    })
    return copy
  }
  function version(s, index) {
    let info = extract(s),
      pixels = 0
    for (const p of values(s.pic_infos)) {
      if (!p) continue
      const usable = [p.largest, p.original, p.large, p.mw2000, p].filter((x) => url(x?.url || x))
      if (usable.length)
        pixels += Math.max(...usable.map((x) => (x?.width || 0) * (x?.height || 0)))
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
    for (const k of ['n', 'videos', 'complete', 'pixels', 'quality']) {
      const score = (v) =>
        k === 'videos'
          ? v.media.filter((x) => x.type === 'video').length
          : k === 'complete'
            ? -v.missing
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
      const postMedia = []
      let backfilled = 0
      function append(m, version) {
        if (
          !postMedia.some(
            (v) =>
              v.type === m.type &&
              ((v.id && m.id && v.id === m.id) || v.candidates.some((u) => m.candidates.includes(u))),
          )
        ) {
          postMedia.push({ ...m, postId: p.postId, version })
          return true
        }
        return false
      }
      for (const m of selected.media) append(m, selected.index)
      if (picks[i] == null) {
        // Merge higher-quality/unblocked candidates for matching media IDs across versions.
        const qualityRank = (u) =>
          /\/(largest|original)\//.test(u) ? 3 : /\/(large|mw2000)\//.test(u) ? 2 : 1
        for (const ver of versions) {
          if (ver.index === selected.index) continue
          for (const m of ver.media) {
            const existing = postMedia.find(
              (v) =>
                v.type === m.type &&
                ((v.id && m.id && v.id === m.id) || v.candidates.some((u) => m.candidates.includes(u))),
            )
            if (existing) {
              const incomingUnblocked = existing.blocked && !m.blocked
              const merged = incomingUnblocked
                ? [...new Set([...m.candidates, ...existing.candidates])]
                : [...new Set([...existing.candidates, ...m.candidates])]
              if (incomingUnblocked) {
                const unblockedSet = new Set(m.candidates)
                merged.sort((a, b) => {
                  const ub = (unblockedSet.has(b) ? 1 : 0) - (unblockedSet.has(a) ? 1 : 0)
                  return ub !== 0 ? ub : qualityRank(b) - qualityRank(a)
                })
                existing.blocked = false
                existing.version = ver.index
              } else {
                merged.sort((a, b) => qualityRank(b) - qualityRank(a))
              }
              existing.candidates = merged
            }
          }
        }
        // Backfill missing/blocked slots across ALL edit versions (exact ID match first, then fallback).
        if (selected.missing > 0) {
          let left = selected.missing
          // Pass 1: exact missing slot IDs (prefer unblocked across versions).
          for (const missId of selected.missingIds || []) {
            if (left <= 0) break
            const candidates = []
            for (const ver of versions) {
              if (ver.index === selected.index) continue
              const found = ver.media.find(
                (m) => m.type === 'image' && m.source !== 'page-cover' && m.id === missId,
              )
              if (found) candidates.push({ m: found, version: ver.index })
            }
            candidates.sort((a, b) => (a.m.blocked ? 1 : 0) - (b.m.blocked ? 1 : 0))
            if (candidates.length && append(candidates[0].m, candidates[0].version)) {
              backfilled++
              left--
            }
          }
          // Pass 2: any remaining gap from other unique images across versions (unblocked first).
          for (const onlyUnblocked of [true, false]) {
            if (left <= 0) break
            for (const ver of versions) {
              if (ver.index === selected.index || left <= 0) continue
              for (const m of ver.media) {
                if (left <= 0) break
                if (m.type !== 'image' || m.source === 'page-cover') continue
                if (onlyUnblocked && m.blocked) continue
                if (append(m, ver.index)) {
                  backfilled++
                  left--
                }
              }
            }
          }
        }
        // Restore original slot order from picIds when available.
        if (Array.isArray(selected.picIds) && selected.picIds.length) {
          const slot = new Map(selected.picIds.map((id, idx) => [String(id), idx]))
          postMedia.sort((a, b) => {
            const sa = a.type === 'image' && slot.has(a.id) ? slot.get(a.id) : 1e6
            const sb = b.type === 'image' && slot.has(b.id) ? slot.get(b.id) : 1e6
            return sa - sb
          })
        }
        if (selected.index)
          for (const m of versions[0].media) {
            if (m.type === 'video' && m.source !== 'pic-video') append(m, 0)
          }
      }
      const remainingMissing = Math.max(0, selected.missing - backfilled)
      if (remainingMissing)
        warnings.push(p.author + ' 有 ' + remainingMissing + ' 项媒体未提供可用地址')
      for (const m of postMedia) media.push({ ...m, index: media.length + 1 })
      return {
        ...details,
        mediaVersion: selected.index,
        mediaVersionTime: selected.time,
        mediaVersionText: selected.index ? selected.text : p.text,
        mediaVersionTextMayBeShort: selected.index ? selected.truncated : !p.full,
        backfilled,
        remainingMissing,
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
      mediaComplete: parts.every((p) => !p.remainingMissing),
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
  return {
    favorites,
    parseId,
    url,
    extract,
    read,
    plan,
    raw,
    mid,
    bid,
    sleep,
    plain,
    parseAPI,
    parseTimeMs,
    stamp,
    SORT_OPTIONS,
    parseSort,
    favoriteEntry,
    sortFavorites,
  }
})()
if (typeof module !== 'undefined') module.exports = WG
