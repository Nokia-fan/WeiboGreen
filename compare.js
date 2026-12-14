const fs = require('node:fs'),
  vm = require('node:vm'),
  assert = require('node:assert/strict')
const core = require('./core.js')
// Compare only the pinned MIT extension's pure transformation functions.
const code = fs
  .readFileSync(process.argv[2] || '../upstream/src/content_script.js', 'utf8')
  .replaceAll('\r\n', '\n')
assert.equal(
  require('node:crypto').createHash('sha256').update(code).digest('hex'),
  '8343ddb782a90121b56e59699d2b0dcd11d2b7a60e0fc1faddd7257b60f7c183',
  'Expected original content_script.js at de94c72',
)
let baseline = {}
vm.runInNewContext(
  code.slice(0, code.indexOf('  async function enqueuePost')) +
    ' globalThis.normalize=normalizePost;})();',
  baseline,
)
const user = { idstr: '123456', screen_name: 'sample' },
  base = {
    mblogid: 'Sample123',
    mid: '12345678901234567',
    user,
    text_raw: 'text',
    created_at: 'Mon Dec 14 09:18:37 +0800 2026',
    topic_struct: [{ topic_title: 'test' }],
  }
const pic = (n) => ({ original: { url: 'https://wx1.sinaimg.cn/large/' + n + '.jpg' } }),
  video = (n) => 'https://f.video.weibocdn.com/' + n + '.mp4'
const img = pic('a'),
  mov = {
    stream_url: video('sd'),
    playback_list: {
      hd: { play_info: { url: video('hd'), bitrate: 6000, width: 1920, height: 1080 } },
      lo: { play_info: { url: video('lo'), bitrate: 400 } },
    },
  }
const cases = {
  single: { pic_infos: { a: img } },
  multi: { pic_infos: { a: img, b: pic('b') } },
  motion: { pic_infos: { a: { ...img, video: video('live') } } },
  mix: {
    mix_media_info: {
      items: [
        { type: 'pic', data: img },
        { type: 'video', data: { media_info: mov } },
      ],
    },
  },
  playback: { page_info: { media_info: { ...mov, pic_info: img } } },
  stream: { page_info: { media_info: { stream_url: video('alone') } } },
  duplicate: { pic_infos: { a: img }, mix_media_info: { items: { more: { type: 'pic', data: img } } } },
  repost: {
    pic_infos: { a: img },
    retweeted_status: {
      ...base,
      mblogid: 'Orig56789',
      mid: '2123456789',
      user: { idstr: '987654', screen_name: 'other' },
      pic_infos: { b: pic('b') },
    },
  },
  text: {},
}
;(async () => {
  for (let [name, s] of Object.entries(cases)) {
    let status = { ...base, ...s },
      old = JSON.parse(JSON.stringify(baseline.normalize(status, 'test')))
    let plan = core.plan(await core.read('test', async () => status))
    for (let k of ['favoriteId', 'postId', 'author', 'authorId', 'createdAt', 'dateStamp', 'tags'])
      assert.deepEqual(plan[k], old[k], name + k)
    assert.equal(plan.posts.at(-1).text, old.text)
    assert.deepEqual(
      plan.media.map((m) => [m.index, m.source, m.type, m.candidates[0]]),
      old.media.map((m) => [m.index, m.key.slice(0, m.key.lastIndexOf('-')), m.type, m.url]),
    )
    console.log(name, 'PASS', plan.media.length)
  }
})()
