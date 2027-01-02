# WeiboGreen Linux 绿色版与命令行指南（CLI）

WeiboGreen 现提供零依赖的 Node.js 便携命令行版本（`cli.js` / `weibogreen`），可直接运行在 Linux（以及 macOS / Windows），无需安装 npm 包、WebView2 或 FFmpeg。归档目录和 `post.json` 与 Windows 绿色版完全兼容，可直接用 `archive.html` 离线浏览。

## 环境要求

- Node.js `>= 20`（内置 `fetch` 与 `node:test`）

## 打包 Linux 绿色包

```bash
bash build-linux.sh
# 产物: dist/WeiboGreen-linux-portable.tar.gz
```

解压后即可直接运行 `./weibogreen` 或 `node cli.js`。

## 登录态（Cookie）配置

### 方式一：扫码登录（推荐）

支持直接用手机微博扫码，自动走完多跳 SSO 跳转链、验证 `weibo.com` 鉴权通过后保存到 `WeiboGreen.Data/cookie.txt`（权限 `0600`）：

```bash
# 一步扫码并等待确认
node cli.js auth login

# 或分两步（方便脚本/AI 先展示二维码再等待）
node cli.js auth login --qr-only --qr-out ./login-qr.png --json
node cli.js auth login --wait --timeout-sec 300 --json
```

Windows 绿色版登录后也会自动把 Cookie 导出到同一个 `WeiboGreen.Data/cookie.txt`，在 GUI 清除登录时会同步删除该文件，两边共享登录态。

### 方式二：文件或标准输入导入

推荐通过文件或标准输入导入 Cookie，避免明文出现在命令行历史中：

```bash
# 从文件导入（保存到工具旁的 WeiboGreen.Data/cookie.txt，权限 0600）
node cli.js auth set --cookie-file /path/to/cookie.txt

# 或通过标准输入导入
printf '%s' "$COOKIE" | node cli.js auth set --stdin

# 检查配置状态（不输出 Cookie 明文）
node cli.js auth status --json

# 清除本地保存的 Cookie
node cli.js auth clear
```

也支持临时通过 `--cookie-file FILE` 或环境变量 `WEIBO_COOKIE` 传入。

## 收藏夹排序与防饥饿下载

默认微博接口按收藏时间**最新优先（`fav-desc`）**返回。为避免早期收藏长期饥饿，可使用正序/逆序和多维度排序：

| 排序方式 | `--sort` | `--order` | 简写 |
| --- | --- | --- | --- |
| 收藏顺序 · 最新优先（默认） | `fav` | `desc` | `fav-desc` |
| 收藏顺序 · 最早优先（防饥饿） | `fav` | `asc` | `fav-asc` / `reverse` / `oldest` |
| 发布时间 · 最新优先 | `publish` | `desc` | `publish-desc` |
| 发布时间 · 最早优先 | `publish` | `asc` | `publish-asc` |
| 作者名 · A→Z / Z→A | `author` | `asc` / `desc` | `author-asc` / `author-desc` |
| 媒体数 · 最多 / 最少优先 | `media` | `desc` / `asc` | `media-desc` / `media-asc` |
| 博文 ID · 最大 / 最小优先 | `id` | `desc` / `asc` | `id-desc` / `id-asc` |

缺失发布时间的博文在按 `publish` 排序时统一排在末尾。

### 常用示例

```bash
# 1. 按最早收藏优先，列出前 20 条（纯 JSON 输出，方便 AI 调用）
node cli.js favorites list --sort fav --order asc --limit 20 --json

# 2. 先预览（dry-run）最早发布的 10 条带媒体收藏
node cli.js favorites download --sort publish-asc --limit 10 --dry-run --json

# 3. 正式下载最早收藏的 20 条媒体博文到指定目录
node cli.js favorites download --sort fav-asc --limit 20 --output ./微博收藏归档 --json

# 4. 连同纯文字微博一起归档
node cli.js favorites download --sort fav-asc --include-text --json

# 5. 下载单条微博（支持链接或 ID）
node cli.js post read https://weibo.com/123456/AbcDefGh --json
node cli.js post download AbcDefGh --output ./微博收藏归档 --json
```

### 取消收藏安全护栏

默认**保留收藏**。只有同时显式传入 `--unfavorite` 与 `--confirm-unfavorite`，并且某条博文满足：
- 为本次**新保存**（非跳过已有）
- 写入后通过指纹和文件大小核验
- 媒体完整且无警告
- 确认为收藏外层博文 ID

才会提交取消收藏请求。只传 `--unfavorite` 而不传 `--confirm-unfavorite` 会直接以退出码 `2` 拒绝执行。

## AI 调用约定

- 加上 `--json` 后，进度日志只写 `stderr`，结果只以纯 JSON 写 `stdout`。
- 退出码：`0` 成功，`1` 运行时错误或存在下载失败，`2` 参数错误，`3` 未配置或登录失效。
- 离线验证可用 `--mock-file FILE`，无需联网即可测试排序、筛选和归档流程。
