# WeiboGreen

**Windows x64 微博阅读与收藏归档工具** · Portable Weibo reader and favorites archiver

[下载 Windows 绿色版](https://github.com/Nokia-fan/WeiboGreen/releases/latest) · [使用说明](使用说明.md) · [功能对照和测试](验证记录.md) · [MIT](LICENSE)

在微博首页浏览时，点博文旁的「读取归档」，就能展开全文、对照编辑记录并把图片、视频和文字一起存到本地。也可以从「我的收藏」筛选作者、勾选博文，或者一次备份全部收藏媒体。

## 快速开始

1. 到 [Releases](https://github.com/Nokia-fan/WeiboGreen/releases/latest) 下载 `WeiboGreen-0.3.0-win-x64.zip`，解压到可写目录，双击 `WeiboGreen.exe`。也可以直接下载单文件 EXE。
2. 在内置微博网页中登录。支持官网提供的扫码或其他登录方式。
3. 打开「我的收藏」。要保存几条，勾选后点「下载所选」。要备份所有带图或视频的收藏，点「扫描并下载全部媒体」。扫描不受当前搜索筛选限制。
4. 点「打开目录」查看文件。初次使用建议先试一条，确认版本和目录符合预期。

需要 Windows x64、.NET Framework 4.8 和 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。无需安装浏览器扩展、Node.js 或 FFmpeg。

## 离线查阅

用 Edge 或 Chrome 打开 [archive.html](archive.html)（可从源码单独保存），点「选择归档目录」，选择「微博收藏归档」。可以搜索作者、正文和博文 ID，筛出缺失媒体的记录，点开一条查看原文和本地图片、视频。无需启动 EXE 或登录。详见[使用说明](使用说明.md#离线查阅)。

## 一条微博，一个文件夹

默认开启「直接打包」。即使只有一张图，也会给它单独建目录。

```text
微博收藏归档/
└── 20260101_示例作者_博文ID/
    ├── 01.jpg
    ├── 02.mp4
    └── post.json
```

- **正文与版本**　保存最新正文、转发原文、发布时间、来源和文件清单。遇到编辑标记时检查可见记录，优先选择图片更完整的版本，也可以手选。旧版配图和当前版视频可以同时保留。
- **媒体与重试**　支持多图、动态照片视频、混合媒体、视频封面和可用的高质量直链。单项失败会继续处理其他文件。重试会复用成功项，默认跳过已核验的相同归档。
- **纯文字**　一键媒体扫描跳过纯文字。单条或「下载所选」可以保存只有文字的博文。
- **收藏管理**　默认保留收藏。只有主动勾选「下载成功后取消收藏」并确认，才会在新归档核验成功后尝试取消。跳过、失败、内容缺失或有警告时不提交。该选项仅对本次任务生效。

## 隐私与限制

登录由微博网页处理，独立浏览器资料保存在 EXE 旁的 `WeiboGreen.Data`。程序不读取日常浏览器的登录库。**不要把该目录、私人归档或带账号信息的截图上传到公开仓库。** 更新时退出旧版，替换 EXE，保留资料目录。登录有效期由微博决定。

只能保存当前账号可访问的内容。微博没有提供的原图、不可见历史版本或受保护的视频无法保证取得。自动选图依赖接口返回的尺寸和来源，相同尺寸的模糊图建议手动核对。微博网页和接口可能变化。本项目与微博官方无隶属关系，请遵守平台规则并尊重作者权益。

## Linux 绿色版与命令行（CLI）

提供零依赖的 Node.js 便携命令行版本（`cli.js` / `weibogreen`），支持 `--json` 结构化输出、收藏夹多维度排序（收藏顺序 / 发布时间 / 作者 / 媒体数 / ID）与正逆序下载（如 `--sort fav --order asc` 最早收藏优先）。详见 [CLI.md](CLI.md)。

```bash
node cli.js favorites list --sort fav-asc --limit 20 --json
node cli.js favorites download --sort fav-asc --limit 20 --dry-run --json
bash build-linux.sh
# 产物位于 dist/WeiboGreen-linux-portable.tar.gz
```

## 构建与测试

在 Windows x64 上使用 PowerShell 7。构建脚本会下载固定版本的 WebView2 SDK、校验 SHA-256，并调用系统 .NET Framework 编译器。测试使用 Node.js 24。

```powershell
./build.ps1
# 产物位于 dist/WeiboGreen.exe
node --test test.js cli.test.js
# 构建并在独立资料目录运行桌面测试
./verify.ps1
```

联网测试和原插件对照方法见 [验证记录](验证记录.md)。

## 项目来源

本项目移植了 [Nokia-fan/weibo-favorites-downloader](https://github.com/Nokia-fan/weibo-favorites-downloader) 的媒体归档逻辑，保留原扩展图标和 MIT 声明。官方桌面运行组件的再发行条款见 [WebView2-LICENSE.txt](WebView2-LICENSE.txt)。
