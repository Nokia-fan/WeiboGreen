using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Drawing;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Net;
using System.Net.Http;
using System.Diagnostics;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Text.RegularExpressions;
using System.Security.Cryptography;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Map = System.Collections.Generic.Dictionary<string, object>;

[assembly:AssemblyTitle("WeiboGreen")]
[assembly:AssemblyProduct("WeiboGreen")]
[assembly:AssemblyDescription("微博首页与收藏")]
[assembly:AssemblyVersion("0.3.0.0")]
[assembly:AssemblyFileVersion("0.3.0.0")]

static class Boot
{
    public static string Home = AppDomain.CurrentDomain.BaseDirectory, Data, Loader;
    public static bool Test, Live;
    public static byte[] Bytes(string name)
    {
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) using (
            var m = new MemoryStream())
        {
            s.CopyTo(m);
            return m.ToArray();
        }
    }
    public static string Read(string name)
    {
        return Encoding.UTF8.GetString(Bytes(name));
    }
    public static string Hash(byte[] b)
    {
        using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(b)).Replace("-", "");
    }
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();
    [STAThread]
    static void Main(string[] args)
    {
        Test = args.Contains("--selftest");
        Live = args.Contains("--live-test");
        Data = Path.Combine(Home, Test || Live ? "TestData" : "WeiboGreen.Data");
        using (var mutex = new Mutex(
                   true, @"Local\WeiboGreen" + Hash(Encoding.UTF8.GetBytes(Data.ToLowerInvariant())), out first))
        {
            if (!first)
            {
                MessageBox.Show("此目录的 WeiboGreen 已经在运行。");
                return;
            }
            try
            {
                SetProcessDPIAware();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
                Directory.CreateDirectory(Data);
                var b = Bytes("loader");
                Loader = Path.Combine(Data, "runtime-" + Hash(b).Substring(0, 12));
                Directory.CreateDirectory(Loader);
                var dll = Path.Combine(Loader, "WebView2Loader.dll");
                if (!File.Exists(dll) || Hash(File.ReadAllBytes(dll)) != Hash(b))
                    File.WriteAllBytes(dll, b);
                AppDomain.CurrentDomain.AssemblyResolve += (s, e) =>
                {
                    var name = new AssemblyName(e.Name).Name;
                    return name == "Microsoft.Web.WebView2.Core" || name == "Microsoft.Web.WebView2.WinForms"
                               ? Assembly.Load(Bytes(name + ".dll"))
                               : null;
                };
                Run();
            }
            catch (Exception e)
            {
                Fail(e);
            }
        }
    }
    static bool first;
    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
    static void Run()
    {
        Application.Run(new MainWindow());
    }
    public static void Fail(Exception e)
    {
        if (Test || Live)
            File.WriteAllText(Path.Combine(Home, "test.log"), e.ToString());
        else
            MessageBox.Show(e.Message + "\n请确认目录可写，并已安装 Microsoft Edge WebView2 运行时。",
                            "WeiboGreen");
        Environment.ExitCode = 1;
    }
}
class MainWindow : Form
{
    WebView2 ui = new WebView2(), site = new WebView2();
    WebView2 service = new WebView2();
    double webTop = 110;
    bool browsing;
    CoreWebView2Environment browserEnv;
    JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 64000000, RecursionLimit = 160 };
    string root, config = Path.Combine(Boot.Data, "folder.txt");
    CancellationTokenSource cancel = new CancellationTokenSource();
    bool closing, busy;
    string verifiedMid = "";
    HashSet<string> confirmed = new HashSet<string>();
    string confirmedUid = "";
    int stopGeneration;
    Action Fit;
    HttpClient client = new HttpClient(new HttpClientHandler {
        AllowAutoRedirect = false, UseCookies = false,
        AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate
    }) { Timeout = TimeSpan.FromSeconds(45) };
    public MainWindow()
    {
        Text = "WeiboGreen  ·  微博首页与收藏";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.Manual;
        var area = Screen.PrimaryScreen.WorkingArea;
        float scale;
        using (var g = CreateGraphics()) scale = g.DpiX / 96f;
        Size = new Size(Math.Min((int)(1140 * scale), (int)(area.Width * .95)),
                        Math.Min((int)(820 * scale), (int)(area.Height * .94)));
        MinimumSize = new Size(Math.Min(820, Width), Math.Min(560, Height));
        Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + (area.Height - Height) / 2);
        if (!Boot.Test && !Boot.Live && (area.Width / scale < 1200 || area.Height / scale < 820))
            WindowState = FormWindowState.Maximized;
        Action fit = () =>
        {
            if (!closing && ui.CoreWebView2 != null)
                ui.ZoomFactor = Math.Max(.25, Math.Min(1, Math.Min(ui.ClientSize.Width / (970.0 * scale),
                                                                   ui.ClientSize.Height / (706.0 * scale))));

            if (!closing && site.CoreWebView2 != null && ui.CoreWebView2 != null && ui.Height > 0 && ui.Width > 0)
            {
                int y = (int)Math.Round(webTop * ui.ZoomFactor * scale);
                site.SetBounds(0, y, ui.Width, Math.Max(1, ui.Height - y));
                site.ZoomFactor = Math.Max(
                    .25, Math.Min(1, Math.Min(site.Width / (1160.0 * scale), site.Height / (650.0 * scale))));
            }
        };
        ui.Resize += (s, e) =>
        {
            if (WindowState != FormWindowState.Minimized && ui.Width > 100)
                fit();
        };
        Fit = fit;
        BackColor = Color.FromArgb(245, 245, 245);
        ui.Dock = DockStyle.Fill;
        Controls.Add(ui);
        site.Visible = false;
        Controls.Add(site);
        site.BringToFront();
        service.Visible = false;
        Controls.Add(service);
        FormClosing += (s, e) =>
        {
            if (busy && !Boot.Test && !Boot.Live &&
                MessageBox.Show("任务尚未结束，确定停止并退出？", "WeiboGreen", MessageBoxButtons.YesNo) !=
                    DialogResult.Yes)
            {
                e.Cancel = true;
                return;
            }
            closing = true;
            cancel.Cancel();
            service.Dispose();
            client.Dispose();
        };
        root = File.Exists(config) ? File.ReadAllText(config)
                                   : Path.Combine(Boot.Test || Boot.Live ? Boot.Data : Boot.Home, "微博收藏归档");
    }
    void Log(string msg)
    {
        if (Boot.Test || Boot.Live)
            File.AppendAllText(Path.Combine(Boot.Home, "test.log"), msg + "\n");
    }
    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        try
        {
            if (Boot.Test || Boot.Live)
            {
                Opacity = 0;
                ShowInTaskbar = false;
                File.WriteAllText(Path.Combine(Boot.Home, "test.log"), "starting\n");
            }
            CoreWebView2Environment.SetLoaderDllFolderPath(Boot.Loader);
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Boot.Data, "Browser"));
            browserEnv = env;
            var sh = site.Handle;
            await site.EnsureCoreWebView2Async(env);
            var w = site.CoreWebView2;

            w.Settings.IsWebMessageEnabled = true;
            w.WebMessageReceived += (a, b) =>
            {
                if (!browsing || !SiteAllowed(b.Source))
                    return;
                string link;
                try
                {
                    link = b.TryGetWebMessageAsString();
                }
                catch
                {
                    return;
                }
                if (Regex.IsMatch(link, @"^https://weibo\.com/\d+/[a-zA-Z0-9]{6,24}$"))
                    Send(new { eventName = "readLink", link = link });
            };
            w.SourceChanged += (a, b) => Send(new { eventName = "location", domain = new Uri(w.Source).Host });
            w.NavigationCompleted += async (a, b) =>
            {
                if (!b.IsSuccess || !SiteAllowed(w.Source) || Boot.Test)
                    return;
                try
                {
                    await site.ExecuteScriptAsync(Boot.Read("feed"));
                }
                catch
                {
                }
            };
            w.Settings.IsPasswordAutosaveEnabled = false;
            w.Settings.IsGeneralAutofillEnabled = false;
            w.Settings.AreHostObjectsAllowed = false;
            w.DownloadStarting += (a, b) => b.Cancel = true;
            w.PermissionRequested += (a, b) => b.State = CoreWebView2PermissionState.Deny;
            w.NewWindowRequested += (a, b) =>
            {
                b.Handled = true;
                if (SiteAllowed(b.Uri))
                    w.Navigate(b.Uri);
            };
            w.NavigationStarting += (a, b) =>
            {
                if (!SiteAllowed(b.Uri))
                    b.Cancel = true;
            };
            w.NavigationCompleted += (a, b) =>
            {
                Log("page " + b.IsSuccess + " " + new Uri(w.Source).Host);
                Send(new { eventName = "check" });
            };
            if (Boot.Test)
            {
                var manager = w.CookieManager;
                var cookies = await manager.GetCookiesAsync("https://weibogreen.invalid/");
                Log(cookies.Any(k => k.Name == "WG_SESSION_TEST" && k.Value == "persistent") ? "COOKIE RESTORED"
                                                                                             : "COOKIE NEW");
                var c1 = manager.CreateCookie("WG_SESSION_TEST", "persistent", "weibogreen.invalid", "/");
                c1.Expires = DateTime.UtcNow.AddDays(2);
                c1.IsSecure = true;
                c1.IsHttpOnly = true;
                manager.AddOrUpdateCookie(c1);
            }
            else
                w.Navigate("https://weibo.com/");
            await ui.EnsureCoreWebView2Async(env);
            var c = ui.CoreWebView2;
            c.NavigationCompleted += (a, b) => Fit();
            w.NavigationCompleted += (a, b) => Fit();
            Fit();
            Log("viewport " + ui.Width + " x " + ui.Height + " zoom " + ui.ZoomFactor);
            c.AddWebResourceRequestedFilter("https://*", CoreWebView2WebResourceContext.Image);
            c.WebResourceRequested += (s, r) =>
            {
                Uri uri;
                if (Uri.TryCreate(r.Request.Uri, UriKind.Absolute, out uri) &&
                    Regex.IsMatch(uri.Host, @"\.(sinaimg\.cn|weibocdn\.com)$"))
                    r.Request.Headers.SetHeader("Referer", "https://weibo.com/");
            };
            c.Settings.AreDevToolsEnabled = false;
            c.Settings.AreDefaultContextMenusEnabled = false;
            c.Settings.AreHostObjectsAllowed = false;
            c.NewWindowRequested += (a, b) => b.Handled = true;
            c.NavigationStarting += (a, b) =>
            {
                if (b.Uri != "about:blank" && !b.Uri.StartsWith("data:text/html"))
                    b.Cancel = true;
            };
            c.WebMessageReceived += Message;
            c.NavigateToString(
                Boot.Read("index").Replace("/*CORE*/", Boot.Read("core")).Replace("/*APP*/", Boot.Read("app")));
            Log("UI loaded");
        }
        catch (Exception ex)
        {
            if (!closing)
            {
                Boot.Fail(ex);
                Close();
            }
        }
    }
    static bool SiteAllowed(string u)
    {
        Uri v;
        return Uri.TryCreate(u, UriKind.Absolute, out v) && v.Scheme == "https" &&
               Regex.IsMatch(v.Host, @"(^|\.)(weibo\.com|weibo\.cn|sina\.com\.cn|sina\.cn)$");
    }
    void Send(object obj)
    {
        if (!closing && ui.CoreWebView2 != null)
            ui.CoreWebView2.PostWebMessageAsJson(json.Serialize(obj));
    }
    static string Str(Map m, string k)
    {
        object v;
        return m.TryGetValue(k, out v) ? Convert.ToString(v) : "";
    }
    static IEnumerable<Map> Rows(Map m, string k)
    {
        return ((System.Collections.IEnumerable)m[k]).Cast<Map>();
    }
    async Task<object> Fetch(string op, string id, string page)
    {
        if (!Regex.IsMatch(id, @"^[a-zA-Z0-9]{1,32}$") || !Regex.IsMatch(page, @"^\d{1,7}$"))
            throw new Exception("编号无效");
        string path;
        switch (op)
        {
        case "show":
            path = "statuses/show?id=" + id;
            break;
        case "editHistory":
            path = "statuses/editHistory?mid=" + id + "&page=" + page;
            break;
        case "longtext":
            path = "statuses/longtext?id=" + id;
            break;
        case "favorites":
            path = "favorites/all_fav?page=" + page + "&with_total=true";
            break;
        case "account":
            {
                var acct = await site.ExecuteScriptAsync(
                    "(()=>{const c=window.$CONFIG||{},u=c.user||{},uid=String(u.idstr||u.id||c.uid||'');return " +
                    "{ready:document.readyState!=='loading'&&!document.title.includes('Visitor " +
                    "System'),main:location.origin==='https://weibo.com',visitor:location.pathname.startsWith('/" +
                    "newlogin'),uid:/^[1-9][0-9]{3,}$/.test(uid)?uid:'',name:u.screen_name||''}})()");
                if (!Boot.Test && !Boot.Live && acct != null && acct.Contains("\"uid\":\"") && !acct.Contains("\"uid\":\"\""))
                    await ExportCookiesForCli();
                return acct;
            }
        default:
            throw new Exception("不支持该请求");
        }

        var apiView = site;
        if (!Boot.Live && !Boot.Test)
        {
            apiView = service;
            if (service.CoreWebView2 == null)
            {
                var sh = service.Handle;
                await service.EnsureCoreWebView2Async(browserEnv);
                var svc = service.CoreWebView2;
                svc.IsMuted = true;
                svc.Settings.IsWebMessageEnabled = false;
                svc.Settings.AreHostObjectsAllowed = false;
                svc.NewWindowRequested += (a, b) => b.Handled = true;
                svc.PermissionRequested += (a, b) => b.State = CoreWebView2PermissionState.Deny;
                svc.DownloadStarting += (a, b) => b.Cancel = true;
                svc.NavigationStarting += (a, b) =>
                {
                    if (!SiteAllowed(b.Uri))
                        b.Cancel = true;
                };
                svc.Navigate("https://weibo.com/");
            }
        }
        int generation = stopGeneration;
        var key = "__wg" + Guid.NewGuid().ToString("N");
        for (int i = 0; i < 100; i++)
        {
            if (generation != stopGeneration)
                throw new OperationCanceledException();
            if (await apiView.ExecuteScriptAsync(
                    "location.origin==='https://weibo.com' && document.readyState!=='loading' && " +
                    "!document.title.includes('Visitor System')") == "true")
                break;
            if (i == 99)
                throw new Exception("请打开登录窗口，完成微博验证后重试");
            await Task.Delay(200);
        }
        var call = "if(location.origin==='https://weibo.com'){fetch('/ajax/" + path +
                   ("',{credentials:'include',headers:{Accept:'application/" +
                    "json','X-Requested-With':'XMLHttpRequest'},signal:AbortSignal.timeout(25000)}).then(async " +
                    "r=>{window.") +
                   key + "=r.ok?await r.text():'HTTP '+r.status}).catch(()=>window." + key + "='network')}";
        await apiView.ExecuteScriptAsync(call);
        for (int i = 0; i < 155; i++)
        {
            await Task.Delay(180);
            if (generation != stopGeneration)
                throw new OperationCanceledException();
            var response = await apiView.ExecuteScriptAsync("window." + key + "??null");
            if (response == "null")
                continue;
            await apiView.ExecuteScriptAsync("delete window." + key);
            var body = json.Deserialize<string>(response);
            if (body == null || !body.TrimStart().StartsWith("{"))
                throw new Exception(
                    body != null && body.StartsWith("HTTP ") ? body : "请在微博窗口检查登录、网络或验证提示");
            return body;
        }
        throw new Exception("请求超时或微博页面已跳转，请重试");
    }
    async Task ExportCookiesForCli()
    {
        try
        {
            if (site.CoreWebView2 == null)
                return;
            var cookies = await site.CoreWebView2.CookieManager.GetCookiesAsync("https://weibo.com/");
            if (cookies == null || cookies.Count == 0)
                return;
            var header = string.Join("; ", cookies.Select(k => k.Name + "=" + k.Value));
            if (header.Contains("SUB=") || header.Contains("SUBP="))
                File.WriteAllText(Path.Combine(Boot.Data, "cookie.txt"), header + "\n", new UTF8Encoding(false));
        }
        catch
        {
        }
    }
    async Task<string> RemoveVerified(string mid, string uid)
    {
        if (Boot.Test || Boot.Live || service.CoreWebView2 == null || !Regex.IsMatch(mid, @"^\d{6,24}$") ||
            !Regex.IsMatch(uid, @"^[1-9]\d{3,}$"))
            return "account";
        string key = "__wg" + Guid.NewGuid().ToString("N");
        var js = "(" + Boot.Read("unfavorite") + "\n)('" + mid + "','" + uid + "').then(x=>window." + key +
                 "=x).catch(()=>window." + key + "='unknown')";
        await service.ExecuteScriptAsync(js);
        for (int i = 0; i < 190; i++)
        {
            await Task.Delay(200);
            var s = await service.ExecuteScriptAsync("window." + key + "??null");
            if (s == "null")
                continue;
            await service.ExecuteScriptAsync("delete window." + key);
            return json.Deserialize<string>(s);
        }
        return "unknown";
    }
    async void Message(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (closing || e.Source != "about:blank")
            return;
        string seq = "";
        try
        {
            var m = json.Deserialize<Map>(e.WebMessageAsJson);
            seq = Str(m, "seq");
            object value = true;
            string op = Str(m, "op");
            switch (op)
            {
            case "init":
                value = new { root = root, test = Boot.Test, live = Boot.Live };
                Log("ready");
                break;
            case "about":
                MessageBox.Show(Boot.Read("mit") + "\r\nWebView2\r\n" + Boot.Read("license"),
                                "WeiboGreen · 开源许可");
                break;
            case "web":
                webTop = Math.Max(50, Math.Min(200, Convert.ToDouble(m["top"])));
                browsing = (bool)m["visible"];
                Fit();
                site.Visible = browsing;
                site.CoreWebView2.IsMuted = !browsing;
                if (browsing)
                    site.BringToFront();
                break;
            case "navigate":
                var browser = site.CoreWebView2;
                switch (Str(m, "where"))
                {
                case "back":
                    if (browser.CanGoBack)
                        browser.GoBack();
                    break;
                case "forward":
                    if (browser.CanGoForward)
                        browser.GoForward();
                    break;
                case "reload":
                    browser.Reload();
                    break;
                case "home":
                    browser.Navigate("https://weibo.com/");
                    break;
                case "hot":
                    browser.Navigate("https://weibo.com/hot");
                    break;
                case "favorites":
                    browser.Navigate("https://weibo.com/u/favorites");
                    break;
                case "search":
                    browser.Navigate("https://s.weibo.com/weibo?q=" + Uri.EscapeDataString(Str(m, "q")));
                    break;
                }
                break;
            case "clear":
                value = false;
                if (MessageBox.Show("清除本工具的微博登录状态和浏览缓存？已下载文件会保留。", "退出账号",
                                    MessageBoxButtons.OKCancel) == DialogResult.OK)
                {
                    value = true;
                    site.CoreWebView2.Stop();
                    await site.CoreWebView2.Profile.ClearBrowsingDataAsync();
                    var sharedCookie = Path.Combine(Boot.Data, "cookie.txt");
                    if (File.Exists(sharedCookie))
                        File.Delete(sharedCookie);
                    site.CoreWebView2.Navigate("https://weibo.com/");
                }
                break;
            case "browse":
                using (var d = new FolderBrowserDialog { SelectedPath = root, Description = "选择归档根目录" })
                {
                    if (d.ShowDialog(this) == DialogResult.OK)
                    {
                        File.WriteAllText(config, d.SelectedPath);
                        root = d.SelectedPath;
                    }
                    value = root;
                }
                break;
            case "open":
                Directory.CreateDirectory(root);
                Process.Start("explorer.exe", "\"" + root + "\"");
                break;

            case "current":
                value = site.Source == null ? "" : site.Source.GetLeftPart(UriPartial.Path);
                break;
            case "online":
                var link = Str(m, "link");
                if (!Regex.IsMatch(link, @"^https://weibo\.com/\d+/[A-Za-z0-9]+$"))
                    throw new Exception("链接无效");
                site.CoreWebView2.Navigate(link);
                break;
            case "api":
                value = await Fetch(Str(m, "kind"), Str(m, "id"), Str(m, "page"));
                break;
            case "stop":
                stopGeneration++;
                confirmed.Clear();
                cancel.Cancel();
                break;
            case "confirmScan":
                value =
                    Boot.Test ||
                    MessageBox.Show(this,
                                    "将从第一页扫描全部收藏，只下载含媒体的微博。此操作不受搜索筛选限制。\n\n" +
                                        (Str(m, "remove") == "True"
                                             ? "已勾选取消收藏。将先完成扫描，再单独确认下载与取消。"
                                             : "保留微博收藏，可随时停止。"),
                                    "扫描并下载全部媒体", MessageBoxButtons.OKCancel, MessageBoxIcon.Information,
                                    MessageBoxDefaultButton.Button2) == DialogResult.OK;
                break;
            case "confirmRemoval":
                confirmed.Clear();
                confirmedUid = "";
                value = false;
                if (Boot.Live || busy)
                    break;
                var ids = ((System.Collections.IEnumerable)m["ids"]).Cast<string>().Distinct().ToArray();
                if (ids.Length == 0 || ids.Any(x => !Regex.IsMatch(x, @"^[A-Za-z0-9]{6,24}$")))
                    break;
                var uid = Str(m, "uid");
                if (!Regex.IsMatch(uid, @"^[1-9]\d{3,}$"))
                    throw new Exception("无法核实登录账号，请先打开微博首页再试。");
                if (Boot.Test ||
                    MessageBox.Show(this,
                                    "本次下载 " + ids.Length +
                                        (" 条微博。每条新文件保存并核验成功后，将从当前微博账号取消对应收藏。\n" +
                                         "\n已有归档、失败和内容不完整的项目会保留。只对本次任务生效。"),
                                    "确认下载后取消收藏", MessageBoxButtons.OKCancel, MessageBoxIcon.Warning,
                                    MessageBoxDefaultButton.Button2) == DialogResult.OK)
                {
                    confirmed = new HashSet<string>(ids);
                    confirmedUid = uid;
                    value = true;
                }
                break;
            case "finishRemoval":
                confirmed.Clear();
                confirmedUid = "";
                verifiedMid = "";
                break;
            case "save":
                if (busy)
                    throw new Exception("正在保存");
                busy = true;
                cancel.Dispose();
                cancel = new CancellationTokenSource();
                try
                {
                    verifiedMid = "";
                    var post = (Map)m["post"];
                    bool remove = Str(m, "remove") == "True" && confirmed.Remove(Str(post, "favoriteId"));
                    var result = await Save(post, (bool)m["pack"], Str(m, "force") == "True", cancel.Token);
                    value = result;
                    if (remove && verifiedMid != "" && !cancel.IsCancellationRequested)
                    {
                        Send(new { eventName = "progress", line = "已保存，正在核对收藏状态…" });
                        try
                        {
                            result["removal"] = Boot.Test ? "simulated:" + verifiedMid
                                                          : await RemoveVerified(verifiedMid, confirmedUid);
                        }
                        catch
                        {
                            result["removal"] = "unknown";
                        }
                    }
                }
                finally
                {
                    verifiedMid = "";
                    busy = false;
                }
                break;
            case "capture":
                if (!Boot.Test && !Boot.Live)
                    throw new Exception();
                using (var file = File.Create(Path.Combine(Boot.Home, "preview.png")))
                    await ui.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, file);
                break;
            case "testlog":
                Log(Str(m, "line"));
                break;
            case "exitTest":
                if (Boot.Test || Boot.Live)
                {
                    Close();
                    return;
                }
                break;
            default:
                throw new Exception("未知操作");
            }
            Send(new { seq = seq, value = value });
        }
        catch (Exception ex)
        {
            Log("error " + ex.Message);
            Send(new { seq = seq, error = ex is OperationCanceledException ? "操作已停止" : ex.Message });
        }
    }

    static string Safe(string value, int limit)
    {
        string s = Regex.Replace(value, @"[\x00-\x1F<>:""/\\|?*\u202A-\u202E\u2066-\u2069]", "_").Trim();
        if (s.Length > limit)
            s = s.Substring(0, limit);
        if (s.Length > 0 && char.IsHighSurrogate(s.Last()))
            s = s.Substring(0, s.Length - 1);
        s = s.TrimEnd(' ', '.');
        if (s == "" || Regex.IsMatch(s, @"^(CON|PRN|AUX|NUL|COM\d|LPT\d)(\.|$)", RegexOptions.IgnoreCase))
            s = "_" + s;
        return s;
    }
    static void CheckMedia(Uri uri)
    {
        if (uri.Scheme != "https" || !uri.IsDefaultPort || uri.UserInfo != "" ||
            !Regex.IsMatch(
                uri.Host,
                @"(^|\.)(sinaimg\.cn|weibocdn\.com|weibocdn\.cn|weibo\.com|weibo\.cn|sinajs\.cn|sina\.com\.cn)$"))
            throw new Exception("非微博媒体地址");
    }
    static string Detect(byte[] b, string type)
    {
        string s = Encoding.ASCII.GetString(b);
        if (type == "video")
        {
            if (s.Length >= 12 && s.Substring(4, 4) == "ftyp")
                return s.Substring(8, 3) == "qt " ? "mov" : "mp4";
            if (b.Length >= 4 && b[0] == 26 && b[1] == 69 && b[2] == 223 && b[3] == 163)
                return "webm";
        }
        else if (b.Length >= 12)
        {
            if (b[0] == 255 && b[1] == 216 && b[2] == 255)
                return "jpg";
            if (b[0] == 137 && s.Substring(1, 3) == "PNG")
                return "png";
            if (s.StartsWith("GIF8"))
                return "gif";
            if (s.Substring(8, 4) == "WEBP")
                return "webp";
            if (s.Substring(4, 8) == "ftypavif")
                return "avif";
        }
        throw new Exception("返回内容不是可识别的图片或视频");
    }
    async Task<string> Download(string address, string tmp, string type, CancellationToken token)
    {
        if (Boot.Test && address.StartsWith("https://test.sinaimg.cn/"))
        {
            Log("fixture " + new Uri(address).AbsolutePath);
            if (address.EndsWith("bad"))
                throw new Exception("模拟失效");
            var bytes = Convert.FromBase64String(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
            File.WriteAllBytes(tmp, bytes);
            return Detect(bytes, type);
        }
        Uri uri = new Uri(address);
        for (int i = 0; i < 5; i++)
        {
            CheckMedia(uri);
            using (var req = new HttpRequestMessage(HttpMethod.Get, uri))
            {
                req.Headers.Referrer = new Uri("https://weibo.com/");
                req.Headers.TryAddWithoutValidation("User-Agent", site.CoreWebView2.Settings.UserAgent);
                using (var r = await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, token))
                {
                    if ((int)r.StatusCode >= 300 && (int)r.StatusCode < 400 && r.Headers.Location != null)
                    {
                        uri = new Uri(uri, r.Headers.Location);
                        continue;
                    }
                    r.EnsureSuccessStatusCode();
                    long count = 0;
                    var size = r.Content.Headers.ContentLength;
                    byte[] buf = new byte[81920], head = new byte[32];
                    using (var input = await r.Content.ReadAsStreamAsync()) using (
                        var f = new FileStream(
                            tmp, FileMode.Create, FileAccess.Write, FileShare.None, 81920,
                            true)) using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(token))
                    {
                        while (true)
                        {
                            timeout.CancelAfter(45000);
                            int n;
                            using (timeout.Token.Register(() => input.Dispose())) n =
                                await input.ReadAsync(buf, 0, buf.Length, timeout.Token);
                            if (n == 0)
                                break;
                            if (count < head.Length)
                                Array.Copy(buf, 0, head, count, Math.Min(n, head.Length - count));
                            await f.WriteAsync(buf, 0, n, token);
                            count += n;
                        }
                    }
                    if (count < 16 || size.HasValue && size.Value != count)
                        throw new Exception("文件不完整");
                    return Detect(head, type);
                }
            }
        }
        throw new Exception("媒体重定向次数过多");
    }
    string Fingerprint(Map p)
    {
        var key = new { complete = p["mediaComplete"],
                        posts = Rows(p, "posts")
                                    .Select(x => new { a = x["postId"], b = x["text"], c = x["mediaVersion"],
                                                       d = x["mediaVersionText"], e = x["full"] })
                                    .ToArray(),
                        media = Rows(p, "media")
                                    .Select(x => new { t = x["type"], id = x["id"],
                                                       u = ((System.Collections.IEnumerable)x["candidates"])
                                                               .Cast<string>()
                                                               .Select(o => o.ToString().Split('?')[0])
                                                               .ToArray() })
                                    .ToArray(),
                        warnings = p["warnings"] };
        return Boot.Hash(Encoding.UTF8.GetBytes(json.Serialize(key)));
    }
    bool Matches(string file, string folder, string fingerprint)
    {
        try
        {
            var old = json.Deserialize<Map>(File.ReadAllText(file));
            return Str(old, "fingerprint") == fingerprint &&
                   Rows(old, "media")
                       .All(m =>
                            {
                                string name = Str(m, "filename");
                                if (!Regex.IsMatch(name, @"^\d+\.[a-z0-9]+$"))
                                    return false;
                                var f = new FileInfo(Path.Combine(folder, name));
                                return f.Exists && f.Length == Convert.ToInt64(m["bytes"]);
                            });
        }
        catch
        {
            return false;
        }
    }
    async Task<Map> Save(Map post, bool pack, bool force, CancellationToken token)
    {
        if (!(bool)post["fullTextComplete"])
            throw new Exception("正文未完整取得，请重新读取后归档");
        var id = Safe(Str(post, "favoriteId"), 32);
        var date = Safe(Str(post, "dateStamp"), 12);
        var author = Safe(Str(post, "author"), 36);
        string parent = pack ? root : Path.Combine(root, "媒体", author);
        string stem = pack ? date + "_" + author + "_" + id : date + "_" + id;
        var fingerprint = Fingerprint(post);
        string folder = Path.Combine(parent, stem),
               meta = pack ? Path.Combine(folder, "post.json") : Path.Combine(root, "metadata", id + ".json");
        for (int n = 2; Directory.Exists(folder) || File.Exists(meta) || File.Exists(folder); n++)
        {
            if (!force && Directory.Exists(folder) && Matches(meta, folder, fingerprint))
                return new Map { { "folder", folder }, { "skip", true } };
            folder = Path.Combine(parent, stem + "_" + n);
            meta =
                pack ? Path.Combine(folder, "post.json") : Path.Combine(root, "metadata", id + "_" + n + ".json");
        }
        Directory.CreateDirectory(parent);
        string stage = Path.Combine(parent, ".wg-" + fingerprint.Substring(0, 20));
        Directory.CreateDirectory(stage);
        if ((File.GetAttributes(stage) & FileAttributes.ReparsePoint) != 0)
            throw new Exception("暂存目录不可为链接");
        var errors = new List<string>();
        var items = Rows(post, "media").ToArray();
        for (int i = 0; i < items.Length; i++)
        {
            token.ThrowIfCancellationRequested();
            var m = items[i];
            var choices = ((System.Collections.IEnumerable)m["candidates"]).Cast<string>().ToArray();
            m["key"] = Str(m, "source") + "-" + (i + 1);
            string num = (i + 1).ToString("D2"), tmp = Path.Combine(stage, num + ".part"), reason = "";
            string marker = Path.Combine(stage, num + ".json");
            if (File.Exists(marker))
            {
                try
                {
                    var cached = json.Deserialize<Map>(File.ReadAllText(marker));
                    string name = Str(cached, "filename");
                    int choice = Convert.ToInt32(cached["candidateIndex"]);
                    if (Regex.IsMatch(name, "^" + num + @"\.[a-z0-9]+$") && choice >= 0 &&
                        choice < choices.Length &&
                        new FileInfo(Path.Combine(stage, name)).Length == Convert.ToInt64(cached["bytes"]))
                    {
                        m["ext"] = Path.GetExtension(name).TrimStart('.');
                        m["filename"] = name;
                        m["candidateIndex"] = choice;
                        m["bytes"] = cached["bytes"];
                        m["url"] = choices[choice].Split('?')[0];
                        m.Remove("candidates");
                        continue;
                    }
                }
                catch (Exception)
                { /* Incomplete marker: fetch this item again. */
                }
            }
            bool ok = false;
            for (int j = 0; j < choices.Length && !ok; j++)
            {
                for (int attempt = 0; attempt <= 3; attempt++)
                {
                    token.ThrowIfCancellationRequested();
                    Send(new { eventName = "progress", line = author + " · " + (i + 1) + " / " + items.Length +
                                                              (j > 0 ? " · 备用源 " + j : "") +
                                                              (attempt > 0 ? " · 重试 " + attempt : "") });
                    try
                    {
                        string ext = await Download(choices[j], tmp, Str(m, "type"), token);
                        string name = num + "." + ext, target = Path.Combine(stage, name);
                        if (File.Exists(target))
                            File.Delete(target);
                        File.Move(tmp, target);
                        m["ext"] = ext;
                        m["filename"] = name;
                        m["bytes"] = new FileInfo(target).Length;
                        m["candidateIndex"] = j;
                        m["url"] = choices[j].Split('?')[0];
                        File.WriteAllText(marker, json.Serialize(new { filename = name, bytes = m["bytes"],
                                                                       candidateIndex = j }));
                        m.Remove("candidates");
                        ok = true;
                        break;
                    }
                    catch (Exception ex)
                    {
                        token.ThrowIfCancellationRequested();
                        reason = ex.Message;
                        if (Boot.Test || reason.Contains("403") || reason.Contains("404") ||
                            reason.Contains("不是可识别"))
                            break;
                    }
                    if (attempt < 3)
                        await Task.Delay(700 * (1 << attempt), token);
                }
            }
            if (!ok)
                errors.Add("第 " + num + " 项下载失败，" + reason);
        }
        if (errors.Count > 0)
            throw new Exception(string.Join("；", errors) + "。其余成功项已暂存，重试将复用");
        token.ThrowIfCancellationRequested();
        post["fingerprint"] = fingerprint;
        string output = json.Serialize(post);
        var valid = items.Select(m => Str(m, "filename")).ToList();
        foreach (var f in Directory.GetFiles(stage))
        {
            if (!valid.Contains(Path.GetFileName(f)) &&
                Regex.IsMatch(Path.GetFileName(f), @"^\d+\.(jpg|mp4|png|gif|webp|webm|avif|mov|part|json)$"))
                File.Delete(f);
        }
        if (pack)
            File.WriteAllText(Path.Combine(stage, "post.json"), output, new UTF8Encoding(false));
        else
            Directory.CreateDirectory(Path.GetDirectoryName(meta));
        Directory.Move(stage, folder);
        if (!pack)
        {
            try
            {
                using (var f = new FileStream(meta, FileMode.CreateNew)) using (var w = new StreamWriter(f))
                    w.Write(output);
            }
            catch
            {
                Directory.Move(folder, stage);
                throw;
            }
        }
        if (!Matches(meta, folder, fingerprint))
            throw new Exception("写入后核验失败，已保留收藏");
        var source = Rows(post, "posts").First();
        if ((bool)post["mediaComplete"] &&
            !((System.Collections.IEnumerable)post["warnings"]).Cast<object>().Any() &&
            Str(source, "postId") == Str(post, "favoriteId"))
            verifiedMid = Str(source, "id");
        return new Map { { "folder", folder },
                         { "skip", false },
                         { "fallback", items.Count(m => Convert.ToInt32(m["candidateIndex"]) > 0) } };
    }
}
