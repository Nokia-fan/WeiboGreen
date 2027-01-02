'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const CLI = path.join(__dirname, 'cli.js')

function runCli(args, { input, env } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    input,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
}

function makeFixture(tmp) {
  const userA = { screen_name: '甲作者', idstr: '1001' }
  const userB = { screen_name: '乙作者', idstr: '1002' }
  const pic = (k) => ({ largest: { url: `https://wx1.sinaimg.cn/large/${k}.png`, width: 400, height: 400 } })

  const p1 = {
    user: userB,
    mid: '50000000000000003',
    mblogid: 'FavNew001',
    created_at: 'Mon Dec 14 09:00:00 +0800 2026',
    text_raw: '最新收藏，发布较新',
    pic_infos: { a: pic('new1') },
  }
  const p2 = {
    user: userA,
    mid: '50000000000000001',
    mblogid: 'FavMid002',
    created_at: 'Mon Jan 01 09:00:00 +0800 2024',
    text_raw: '中间收藏，发布最早',
    pic_infos: { a: pic('mid1'), b: pic('mid2') },
  }
  const p3 = {
    user: userA,
    mid: '50000000000000002',
    mblogid: 'FavOld003',
    created_at: null,
    text_raw: '最早收藏，纯文字',
  }
  const fixture = {
    total: 3,
    favoritePages: [
      { ok: 1, data: { status: [p1, p2], total_number: 3 }, total_page: 2 },
      { ok: 1, data: { status: [p3], total_number: 3 }, total_page: 2 },
    ],
    posts: {
      FavNew001: p1,
      FavMid002: p2,
      FavOld003: p3,
    },
  }
  const file = path.join(tmp, 'mock.json')
  fs.writeFileSync(file, JSON.stringify(fixture), 'utf8')
  return file
}

test('CLI auth 生命周期且不泄露明文 Cookie', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-cli-auth-'))
  try {
    const dataDir = path.join(tmp, 'data')
    let r = runCli(['auth', 'status', '--data-dir', dataDir, '--json'])
    assert.equal(r.status, 0)
    assert.equal(JSON.parse(r.stdout).configured, false)

    const secret = 'SUB=secret_value_12345; XSRF-TOKEN=xsrf_abc'
    r = runCli(['auth', 'set', '--stdin', '--data-dir', dataDir, '--json'], { input: secret })
    assert.equal(r.status, 0)
    assert.equal(JSON.parse(r.stdout).hasXsrfToken, true)
    assert.ok(!r.stdout.includes('secret_value_12345'))
    assert.ok(!r.stderr.includes('secret_value_12345'))

    r = runCli(['auth', 'status', '--data-dir', dataDir, '--json'])
    assert.equal(r.status, 0)
    const status = JSON.parse(r.stdout)
    assert.equal(status.configured, true)
    assert.equal(status.hasXsrfToken, true)
    assert.ok(!r.stdout.includes('secret_value_12345'))

    r = runCli(['auth', 'clear', '--data-dir', dataDir, '--json'])
    assert.equal(r.status, 0)
    assert.equal(JSON.parse(r.stdout).cleared, true)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('CLI favorites list 支持正序/逆序与多维度排序', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-cli-list-'))
  try {
    const mock = makeFixture(tmp)
    let r = runCli(['favorites', 'list', '--mock-file', mock, '--sort', 'fav', '--order', 'asc', '--json'])
    assert.equal(r.status, 0, r.stderr)
    let out = JSON.parse(r.stdout)
    assert.deepEqual(out.items.map((x) => x.id), ['FavOld003', 'FavMid002', 'FavNew001'])

    r = runCli(['favorites', 'list', '--mock-file', mock, '--sort', 'publish-asc', '--json'])
    assert.equal(r.status, 0)
    out = JSON.parse(r.stdout)
    assert.deepEqual(out.items.map((x) => x.id), ['FavMid002', 'FavNew001', 'FavOld003'])

    r = runCli(['favorites', 'list', '--mock-file', mock, '--sort', 'media-desc', '--media-only', '--limit', '1', '--json'])
    assert.equal(r.status, 0)
    out = JSON.parse(r.stdout)
    assert.deepEqual(out.items.map((x) => x.id), ['FavMid002'])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('CLI favorites download 逆序下载、跳过纯文字、去重与双重确认保护', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-cli-dl-'))
  try {
    const mock = makeFixture(tmp)
    const outDir = path.join(tmp, 'archive')

    // 未提供 --confirm-unfavorite 应拒绝执行
    let r = runCli(['favorites', 'download', '--mock-file', mock, '--output', outDir, '--unfavorite', '--json'])
    assert.equal(r.status, 2)

    // dry-run 不创建目录
    r = runCli(['favorites', 'download', '--mock-file', mock, '--output', outDir, '--sort', 'fav-asc', '--dry-run', '--json'])
    assert.equal(r.status, 0)
    const dry = JSON.parse(r.stdout)
    assert.equal(dry.dryRun, true)
    assert.deepEqual(dry.items.map((x) => x.id), ['FavOld003', 'FavMid002', 'FavNew001'])
    assert.equal(fs.existsSync(outDir), false)

    // 正式下载（逆序：最早收藏优先）
    r = runCli(['favorites', 'download', '--mock-file', mock, '--output', outDir, '--sort', 'fav-asc', '--json'])
    assert.equal(r.status, 0, r.stderr)
    const res1 = JSON.parse(r.stdout)
    assert.equal(res1.done, 2)
    assert.equal(res1.skip, 0)
    assert.equal(res1.textOnly, 1)
    assert.equal(res1.errors, 0)
    assert.deepEqual(res1.items.map((x) => x.id), ['FavOld003', 'FavMid002', 'FavNew001'])

    // 检查归档文件结构与 post.json
    const midFolder = path.join(outDir, '20240101_甲作者_FavMid002')
    assert.ok(fs.existsSync(path.join(midFolder, '01.png')))
    assert.ok(fs.existsSync(path.join(midFolder, '02.png')))
    const postJson = JSON.parse(fs.readFileSync(path.join(midFolder, 'post.json'), 'utf8'))
    assert.equal(postJson.postId, 'FavMid002')
    assert.equal(postJson.media.length, 2)

    // 再次运行应跳过已核验归档
    r = runCli(['favorites', 'download', '--mock-file', mock, '--output', outDir, '--sort', 'fav-asc', '--unfavorite', '--confirm-unfavorite', '--json'])
    assert.equal(r.status, 0)
    const res2 = JSON.parse(r.stdout)
    assert.equal(res2.skip, 2)
    assert.equal(res2.done, 0)
    assert.equal(res2.removed, 0)
    assert.equal(res2.retained, 2)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('CLI post read / download 与无 Cookie 退出码 3', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-cli-post-'))
  try {
    const mock = makeFixture(tmp)
    const outDir = path.join(tmp, 'archive')

    let r = runCli(['post', 'read', 'FavNew001', '--mock-file', mock, '--json'])
    assert.equal(r.status, 0)
    assert.equal(JSON.parse(r.stdout).postId, 'FavNew001')

    r = runCli(['post', 'download', 'FavNew001', '--mock-file', mock, '--output', outDir, '--json'])
    assert.equal(r.status, 0)
    assert.equal(JSON.parse(r.stdout).skip, false)

    const emptyData = path.join(tmp, 'empty')
    r = runCli(['favorites', 'list', '--data-dir', emptyData, '--json'], { env: { WEIBO_COOKIE: '' } })
    assert.equal(r.status, 3)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
