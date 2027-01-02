'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const W = require('./core.js')
const user = { screen_name: '作者', idstr: '10000000000000001' }
const status = {
  user,
  mid: '21000000000000001',
  mblogid: 'ZxY123456',
  created_at: 'Mon Dec 14 09:18:37 +0800 2026',
  text_raw: '最新正文',
}
const url = (k) => 'https://wx1.sinaimg.cn/large/' + k + '.jpg'
const pic = (k, w = 200) => ({ largest: { url: url(k), width: w, height: w } })
const media = (k) => ({ stream_url: 'https://f.video.weibocdn.com/' + k + '.mp4' })
async function read(s, history = [], extra = {}) {
  return W.read('test', async (kind, id, page) => {
    if (extra[kind]) return extra[kind](id, page)
    if (kind === 'show') return s
    if (kind === 'editHistory') return { total: history.length, statuses: history.slice(page - 1, page) }
    throw Error('无权限')
  })
}
test('发布时间为 null 时归档日期显示未知日期', async () => {
  const x = W.plan(await read({ ...status, created_at: null }))
  assert.equal(x.dateStamp, '未知日期')
  assert.equal(x.posts[0].dateStamp, '未知日期')
})
test('电脑、移动端、数字 ID、分享文本', () => {
  for (const a of [
    'https://weibo.com/111/Abc123456?q=z',
    'https://m.weibo.cn/status/Abc123456',
    '原文 https://www.weibo.com/u/111/Abc123456 。',
    'Abc123456',
  ])
    assert.equal(W.parseId(a), 'Abc123456')
  assert.equal(W.parseId('https://m.weibo.cn/detail/5375955427658465'), '5375955427658465')
  assert.equal(W.parseId('https://weibo.com.evil.invalid/123/Abc123456'), undefined)
})
test('仅官方媒体，拒绝本地、非标准端口与伪造后缀', () => {
  for (let a of [
    'file:///c:/test',
    'https://127.0.0.1',
    'https://wx1.sinaimg.cn.invalid/a',
    'http://x.sinaimg.cn:7000/',
    'https://x@weibo.com',
  ])
    assert.equal(W.url(a), '')
  assert.equal(W.url('//wx1.sinaimg.cn/a.png'), 'https://wx1.sinaimg.cn/a.png')
})
test('按 pic_ids 排序，优先高分辨率、保留备用源，混合图片去重', () => {
  let a = pic('a', 3000)
  a.original = { url: url('compressed'), width: 1080, height: 1080 }
  const s = {
    pic_ids: ['z', 'a'],
    pic_infos: { a, z: pic('z') },
    mix_media_info: { items: [{ type: 'pic', data: a }] },
  }
  const x = W.extract(s)
  assert.equal(x.media.length, 2)
  assert.equal(x.media[0].id, 'z')
  assert.deepEqual(x.media[1].candidates, [url('a'), url('compressed')])
})
test('纯文字、表情、换行和 64 位 ID', async () => {
  const s = { ...status, text_raw: undefined, text: '甲<br/>乙 &amp; 丙<img alt="[笑]">' }
  let p = W.plan(await read(s))
  assert.equal(p.text, '甲\n乙 & 丙[笑]')
  assert.equal(p.media.length, 0)
  assert.equal(p.authorId, user.idstr)
})
test('分页找图并保留最新正文，手选当前版', async () => {
  const now = { ...status, edit_count: 2, pic_infos: { a: pic('a') } }
  const versions = [
    now,
    { text_raw: '编辑前', pic_infos: { a: pic('a'), b: pic('b') } },
    { pic_infos: { c: pic('c'), d: pic('d') } },
  ]
  const posts = await read(now, versions)
  const p = W.plan(posts)
  assert.equal(p.text, status.text_raw)
  assert.equal(p.posts[0].mediaVersion, 2)
  assert.equal(p.posts[0].mediaVersionText, '编辑前')
  assert.equal(p.media.length, 2)
  assert.equal(W.plan(posts, [0]).media.length, 1)
  assert.equal(W.plan(posts, [3]).media[0].id, 'c')
})
test('同图数选更清晰版本，相同条件保留当前', async () => {
  for (const [w, expected] of [
    [400, 1],
    [200, 0],
    [150, 0],
  ]) {
    const p = W.plan(
      await read({ ...status, edit_count: 1, pic_infos: { a: pic('a') } }, [
        { pic_infos: { b: pic('b', w) } },
      ]),
    )
    assert.equal(p.posts[0].mediaVersion, expected)
  }
})
test('长文与转发原文各自展开', async () => {
  const s = {
    ...status,
    isLongText: true,
    retweeted_status: {
      ...status,
      isLongText: true,
      mid: '11',
      mblogid: 'Zz1111111',
      pic_infos: { a: pic('a') },
    },
  }
  const p = W.plan(
    await read(s, [], { longtext: (id) => ({ data: { longTextContent_raw: id + '全文🌿' } }) }),
  )
  assert.equal(p.text, status.mid + '全文🌿\n\n//@作者：11全文🌿')
  assert.equal(p.media.length, 1)
  assert.equal(p.fullTextComplete, true)
})
test('长文失败不将摘要当正文，历史失败有提示', async () => {
  let p = W.plan(
    await read({ ...status, isLongText: true, edit_count: 2 }, [], {
      editHistory: () => {
        throw Error('未登录')
      },
    }),
  )
  assert.equal(p.fullTextComplete, false)
  assert.equal(p.warnings.length, 2)
})
test('当前视频、历史图片合并，指定记录时不混版', async () => {
  let posts = await read({ ...status, edit_count: 1, page_info: { media_info: media('now') } }, [
    { pic_infos: { old: pic('old') } },
  ])
  assert.deepEqual(
    W.plan(posts).media.map((x) => x.version),
    [1, 0],
  )
  assert.deepEqual(
    W.plan(posts, [1]).media.map((x) => x.type),
    ['image'],
  )
})
test('不选不可见、已删除或其他作者的记录', async () => {
  const pics = { pic_infos: { a: pic('a') } }
  const p = W.plan(
    await read({ ...status, edit_count: 2 }, [
      { ...pics, deleted: 1 },
      { ...pics, user: { idstr: '7' } },
    ]),
  )
  assert.equal(p.media.length, 0)
})
test('重复分页有终止条件', async () => {
  const p = W.plan(
    await read({ ...status, edit_count: 9 }, [], {
      editHistory: () => ({ statuses: [status], total: 10 }),
    }),
  )
  assert.match(p.warnings[0], /分页异常/)
})
test('视频排序、动态照片和漏图报告', () => {
  const v = {
    playback_list: [
      { play_info: { bitrate: 100, url: media('low').stream_url } },
      { play_info: { bitrate: 300, url: media('high').stream_url } },
    ],
  }
  const x = W.extract({
    pic_num: 2,
    pic_infos: { a: { ...pic('a'), video: media('live').stream_url } },
    page_info: { media_info: v },
  })
  assert.equal(x.missing, 1)
  assert.equal(x.media.length, 3)
  assert.equal(x.media[2].candidates[0], media('high').stream_url)
})
test('大整数 ID 从 JSON 无损取得', () => {
  assert.equal(W.parseAPI('{"id":1234567890123456789}').id, '1234567890123456789')
})
test('手选记录不可用时提示重新选择', async () => {
  const ps = await read(status)
  assert.throws(() => W.plan(ps, [7]), /重新选择/)
})
test('标有已处理且没有 edit_count 时也检查历史', async () => {
  const p = W.plan(
    await read({ ...status, title: { text: '已处理' } }, [{ pic_infos: { a: pic('a') } }]),
  )
  assert.equal(p.media.length, 1)
  assert.equal(p.posts[0].mediaVersion, 1)
})
test('没有可用媒体地址时明确标记缺失', async () => {
  const p = W.plan(await read({ ...status, pic_num: 1, pic_infos: { a: {} } }))
  assert.equal(p.mediaComplete, false)
  assert.match(p.warnings.join(','), /未提供/)
})
test('网页版嵌套收藏和总页数', () => {
  const rows = [status],
    page = W.favorites({ ok: 1, data: { status: rows, total_number: '57' }, total_page: '3' })
  assert.deepEqual(page, { rows, total: 57, pages: 3 })
})
test('旧版收藏数组、空收藏和异常格式分开处理', () => {
  assert.equal(W.favorites({ data: [status] }).rows[0], status)
  assert.deepEqual(W.favorites({ data: { status: [], total_number: 0 } }).rows, [])
  assert.throws(() => W.favorites({ data: { message: 'temporary' } }), /格式/)
})
const vm = require('node:vm'),
  fs = require('node:fs')
const removeCode = fs.readFileSync(require.resolve('./unfavorite.js'), 'utf8')
async function simulateRemoval({
  uid = '10001',
  cookie = 'XSRF-TOKEN=test',
  active = true,
  ack = 'ok',
  mismatch = false,
} = {}) {
  let calls = [],
    updated = false
  const mid = '5381234567890123'
  const remove = vm.runInNewContext('(' + removeCode + '\n)', {
    AbortSignal,
    location: { origin: 'https://weibo.com' },
    window: { $CONFIG: { uid: '10001' } },
    document: { cookie },
    fetch: async (url, options) => {
      if (options.method === 'POST') {
        calls.push([url, options.body])
        if (ack === 'throw') throw Error('network')
        updated = ack === 'ok' || ack === 'check'
        return {
          ok: true,
          json: async () => ({
            ok: ack === 'reject' ? 0 : 1,
            status: ack === 'ok' ? { idstr: mid, favorited: false } : {},
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          idstr: mismatch ? '999999999999' : mid,
          favorited: updated ? false : active,
        }),
      }
    },
  })
  return { code: await remove(mid, uid), calls }
}
test('只对正确账号下仍收藏的目标发一次请求', async () => {
  const result = await simulateRemoval()
  assert.equal(result.code, 'removed')
  assert.deepEqual(result.calls, [['/ajax/statuses/destoryFavorites', '{"id":"5381234567890123"}']])
})
test('登录冲突、无验证信息、编号不符、未收藏时不提交', async () => {
  for (let config of [
    { uid: '10002' },
    { cookie: '' },
    { mismatch: true },
    { active: false },
    { active: null },
  ]) {
    const r = await simulateRemoval(config)
    assert.notEqual(r.code, 'removed')
    assert.equal(r.calls.length, 0)
  }
})
test('失败与状态不明确分别记录，绝不重复提交', async () => {
  for (let [ack, code] of [
    ['reject', 'rejected'],
    ['throw', 'unknown'],
    ['stale', 'unknown'],
    ['check', 'removed'],
  ]) {
    const r = await simulateRemoval({ ack })
    assert.equal(r.code, code)
    assert.equal(r.calls.length, 1)
  }
})
test('收藏夹多维度排序：收藏顺序、发布时间、作者、媒体数、大整数 ID', () => {
  const mk = (id, mid, favIndex, author, created_at, picCount) => {
    const pic_infos = {}
    for (let i = 0; i < picCount; i++) pic_infos['p' + i] = pic(id + '_' + i)
    return W.favoriteEntry(
      { user: { screen_name: author, idstr: '1' }, mid, mblogid: id, created_at, text_raw: id, pic_infos },
      favIndex,
    )
  }
  const items = [
    mk('newestFav', '90071992547409930', 0, '乙', 'Mon Dec 14 09:00:00 +0800 2026', 1),
    mk('midFavOld', '90071992547409920', 1, '甲', 'Mon Jan 01 09:00:00 +0800 2024', 3),
    mk('oldestFavNoDate', '90071992547409925', 2, '丙', null, 0),
  ]
  const ids = (by, order) => W.sortFavorites(items, by, order).map((x) => x.id)
  assert.deepEqual(ids('fav', 'desc'), ['newestFav', 'midFavOld', 'oldestFavNoDate'])
  assert.deepEqual(ids('fav', 'asc'), ['oldestFavNoDate', 'midFavOld', 'newestFav'])
  assert.deepEqual(ids('fav-asc'), ['oldestFavNoDate', 'midFavOld', 'newestFav'])
  assert.deepEqual(ids('reverse'), ['oldestFavNoDate', 'midFavOld', 'newestFav'])
  assert.deepEqual(ids('oldest'), ['oldestFavNoDate', 'midFavOld', 'newestFav'])
  assert.deepEqual(ids('publish', 'desc'), ['newestFav', 'midFavOld', 'oldestFavNoDate'])
  assert.deepEqual(ids('publish', 'asc'), ['midFavOld', 'newestFav', 'oldestFavNoDate'])
  assert.deepEqual(ids('media', 'desc'), ['midFavOld', 'newestFav', 'oldestFavNoDate'])
  assert.deepEqual(ids('media', 'asc'), ['oldestFavNoDate', 'newestFav', 'midFavOld'])
  assert.deepEqual(ids('id', 'desc'), ['newestFav', 'oldestFavNoDate', 'midFavOld'])
  assert.deepEqual(ids('id', 'asc'), ['midFavOld', 'oldestFavNoDate', 'newestFav'])
  assert.deepEqual(ids('author', 'asc'), ['丙', '甲', '乙'].map((a) => items.find((x) => x.author === a).id))
  assert.deepEqual(ids('author', 'desc'), ['乙', '甲', '丙'].map((a) => items.find((x) => x.author === a).id))
})
test('parseTimeMs 支持字符串与 10/13 位时间戳', () => {
  assert.equal(W.parseTimeMs(null), null)
  assert.equal(W.parseTimeMs(''), null)
  assert.equal(W.parseTimeMs('1700000000'), 1700000000000)
  assert.equal(W.parseTimeMs('1700000000000'), 1700000000000)
  assert.equal(W.stamp('1700000000').length, 8)
})
test('同图数优先无缺失版本，并在缺失时从历史补全去重', async () => {
  const now = {
    ...status,
    edit_count: 1,
    pic_num: 2,
    pic_ids: ['a', 'b'],
    pic_infos: { a: pic('a'), b: {} },
  }
  const posts = await read(now, [
    { pic_infos: { a: pic('a'), c: pic('c') } },
  ])
  const p = W.plan(posts)
  assert.equal(p.posts[0].mediaVersion, 1)
  assert.equal(p.media.length, 2)
  assert.equal(p.mediaComplete, true)
})
test('匹配媒体 ID 时自动把历史更高清候选源排在前面', async () => {
  const lowA = { bmiddle: { url: 'https://wx1.sinaimg.cn/bmiddle/a.jpg', width: 440, height: 440 } }
  const hiA = { original: { url: 'https://wx1.sinaimg.cn/original/a.jpg', width: 2000, height: 2000 } }
  const now = { ...status, edit_count: 1, pic_ids: ['a', 'b'], pic_infos: { a: lowA, b: pic('b') } }
  const posts = await read(now, [{ pic_ids: ['a'], pic_infos: { a: hiA } }])
  const p = W.plan(posts)
  assert.equal(p.media.length, 2)
  assert.equal(p.media[0].candidates[0], 'https://wx1.sinaimg.cn/original/a.jpg')
})
test('交叉屏蔽场景：当前版缺第7张、旧版缺第8张，拼回9/9并保序去重无误报', async () => {
  const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9']
  const makeInfos = (skip) => {
    const out = {}
    for (const id of ids) out[id] = id === skip ? {} : pic(id)
    return out
  }
  const now = { ...status, edit_count: 1, pic_num: 9, pic_ids: ids, pic_infos: makeInfos('p7') }
  const v1 = { pic_num: 9, pic_ids: ids, pic_infos: makeInfos('p8') }
  const p = W.plan(await read(now, [v1]))
  assert.equal(p.mediaComplete, true)
  assert.equal(p.warnings.length, 0)
  assert.equal(p.posts[0].backfilled, 1)
  assert.equal(p.posts[0].remainingMissing, 0)
  assert.deepEqual(
    p.media.map((m) => m.id),
    ids,
  )
  assert.equal(p.media[6].version, 1)
})
test('三版本拼图且含部分恢复时正确报告剩余缺失数', async () => {
  const ids = ['p1', 'p2', 'p3', 'p4']
  const mk = (skips) => {
    const out = {}
    for (const id of ids) out[id] = skips.includes(id) ? {} : pic(id)
    return { pic_num: 4, pic_ids: ids, pic_infos: out }
  }
  const now = { ...status, edit_count: 2, ...mk(['p2', 'p4']) }
  const v1 = mk(['p3', 'p4'])
  const p = W.plan(await read(now, [v1]))
  assert.equal(p.media.length, 3)
  assert.equal(p.posts[0].backfilled, 1)
  assert.equal(p.posts[0].remainingMissing, 1)
  assert.equal(p.mediaComplete, false)
  assert.match(p.warnings[0], /1 项/)
})
test('同 ID 图片在当前版被标记 pic_status 屏蔽时优先采用旧版未屏蔽原图', async () => {
  const blocked = { ...pic('p1', 1200), pic_status: 1 }
  const clean = { largest: { url: 'https://wx1.sinaimg.cn/large/p1_clean.jpg', width: 900, height: 900 } }
  const now = { ...status, edit_count: 1, pic_ids: ['p1'], pic_infos: { p1: blocked } }
  const v1 = { pic_ids: ['p1'], pic_infos: { p1: clean } }
  const p = W.plan(await read(now, [v1]))
  assert.equal(p.media.length, 1)
  assert.equal(p.media[0].blocked, false)
  assert.equal(p.media[0].candidates[0], 'https://wx1.sinaimg.cn/large/p1_clean.jpg')
})
