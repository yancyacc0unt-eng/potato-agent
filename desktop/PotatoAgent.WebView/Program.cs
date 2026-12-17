using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace PotatoAgent.Desktop;

internal static class Program
{
    private const string MutexName = @"Local\PotatoAgent.WebView.SingleInstance";

    [STAThread]
    private static void Main()
    {
        using var mutex = new Mutex(true, MutexName, out bool createdNew);
        if (!createdNew)
        {
            MessageBox.Show(
                "Potato Agent 已经在运行。\n请切换到已打开的窗口。",
                "Potato Agent",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information);
            return;
        }

        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (_, args) => ShowFatalError(args.Exception);

        DesktopHost? host = null;
        try
        {
            host = DesktopHost.Start();
            using (host)
            {
                Application.Run(new MainForm(host));
            }
        }
        catch (Exception error)
        {
            ShowFatalError(error);
        }
        finally
        {
            host?.Dispose();
        }
    }

    private static void ShowFatalError(Exception error)
    {
        MessageBox.Show(
            "Potato Agent 启动失败。\n\n" + error.Message,
            "Potato Agent · 启动失败",
            MessageBoxButtons.OK,
            MessageBoxIcon.Error);
    }
}

/// <summary>
/// Owns the bundled Node backend. The process is assigned to a kill-on-close Job Object,
/// so no backend or PowerShell child is left behind if the desktop process exits or crashes.
/// </summary>
internal sealed class DesktopHost : IDisposable
{
    private readonly string _appDir;
    private readonly string _nodeExe;
    private readonly string _serverPath;
    private readonly string _logPath;
    private readonly object _logLock = new();
    private FileStream? _logStream;
    private StreamWriter? _log;
    private Process? _node;
    private ProcessJob? _job;
    private HttpClient? _http;
    private bool _disposed;

    public string AppDataRoot { get; }
    public string WorkspaceDir { get; }
    public string WebViewDataDir => Path.Combine(AppDataRoot, "WebView2");
    public string LogPath => _logPath;
    public string Url { get; private set; } = string.Empty;

    private DesktopHost(string appDir, string nodeExe, string serverPath)
    {
        _appDir = appDir;
        _nodeExe = nodeExe;
        _serverPath = serverPath;

        string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string overrideDataRoot = Environment.GetEnvironmentVariable("POTATO_APP_DATA_DIR") ?? string.Empty;
        AppDataRoot = string.IsNullOrWhiteSpace(overrideDataRoot)
            ? Path.Combine(localAppData, "PotatoAgent")
            : Path.GetFullPath(overrideDataRoot);

        string overrideWorkspace = Environment.GetEnvironmentVariable("POTATO_APP_WORKSPACE_DIR") ?? string.Empty;
        if (!string.IsNullOrWhiteSpace(overrideWorkspace))
        {
            WorkspaceDir = Path.GetFullPath(overrideWorkspace);
        }
        else
        {
            string docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
            if (string.IsNullOrWhiteSpace(docs)) docs = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            WorkspaceDir = Path.Combine(docs, "PotatoAgent", "workspace");
        }

        string logsDir = Path.Combine(AppDataRoot, "logs");
        Directory.CreateDirectory(logsDir);
        _logPath = Path.Combine(logsDir, "server.log");
        RotateLogIfNeeded(_logPath);
        _logStream = new FileStream(_logPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
        _log = new StreamWriter(_logStream, new UTF8Encoding(false)) { AutoFlush = true };
        Log("========== Potato Agent desktop launch ==========");
    }

    public static DesktopHost Start()
    {
        string baseDir = AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        string appDir = Path.Combine(baseDir, "app");
        string nodeExe = Path.Combine(baseDir, "node", "node.exe");
        string serverPath = Path.Combine(appDir, "server.mjs");
        if (!File.Exists(nodeExe))
            throw new FileNotFoundException("找不到打包内的 Node 运行时（node\\node.exe）。请重新运行 build.cmd 构建。", nodeExe);
        if (!File.Exists(serverPath))
            throw new FileNotFoundException("找不到打包内的 Agent 后端（app\\server.mjs）。请重新运行 build.cmd 构建。", serverPath);

        var host = new DesktopHost(appDir, nodeExe, serverPath);
        try
        {
            host.StartBackend();
            return host;
        }
        catch
        {
            host.Dispose();
            throw;
        }
    }

    private void StartBackend()
    {
        SeedFirstRunWorkspace();
        int port = FindFreePort();
        Url = $"http://127.0.0.1:{port}/";
        var info = new ProcessStartInfo
        {
            FileName = _nodeExe,
            WorkingDirectory = _appDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = new UTF8Encoding(false),
            StandardErrorEncoding = new UTF8Encoding(false),
        };
        info.ArgumentList.Add(_serverPath);
        info.Environment["PORT"] = port.ToString(CultureInfo.InvariantCulture);
        info.Environment["POTATO_HOST"] = "127.0.0.1";
        info.Environment["POTATO_DATA_DIR"] = Path.Combine(AppDataRoot, "data");
        info.Environment["POTATO_WORKSPACE_DIR"] = WorkspaceDir;

        var node = new Process { StartInfo = info, EnableRaisingEvents = true };
        var job = new ProcessJob();
        try
        {
            if (!node.Start()) throw new InvalidOperationException("无法启动内置 Node 服务。");
            _node = node;
            _job = job;
            job.Add(node);
            node.OutputDataReceived += (_, e) => { if (!string.IsNullOrEmpty(e.Data)) Log(e.Data); };
            node.ErrorDataReceived += (_, e) => { if (!string.IsNullOrEmpty(e.Data)) Log("[stderr] " + e.Data); };
            node.BeginOutputReadLine();
            node.BeginErrorReadLine();
        }
        catch
        {
            try { node.Dispose(); } catch { }
            job.Dispose();
            throw;
        }

        var handler = new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false };
        _http = new HttpClient(handler) { Timeout = TimeSpan.FromMilliseconds(900) };
        DateTime deadline = DateTime.UtcNow.AddSeconds(35);
        while (DateTime.UtcNow < deadline)
        {
            if (node.HasExited)
            {
                throw new InvalidOperationException(
                    $"内置 Agent 服务提前退出（退出码 {node.ExitCode}）。\n\n{ReadLogTail(14)}");
            }
            try
            {
                using var response = _http.GetAsync(Url + "api/health").GetAwaiter().GetResult();
                if (response.IsSuccessStatusCode)
                {
                    Log($"Backend healthy at {Url}");
                    return;
                }
            }
            catch
            {
                // Still starting.
            }
            Thread.Sleep(140);
        }
        throw new TimeoutException(
            "等待内置 Agent 服务启动超时（35 秒）。\n\n" + ReadLogTail(14) +
            $"\n\n日志位置：{_logPath}");
    }

    private void SeedFirstRunWorkspace()
    {
        Directory.CreateDirectory(WorkspaceDir);
        string marker = Path.Combine(AppDataRoot, "workspace-initialized");
        if (File.Exists(marker)) return;

        string seedDir = Path.Combine(_appDir, "seed-workspace");
        bool empty = !Directory.EnumerateFileSystemEntries(WorkspaceDir).Any();
        if (empty && Directory.Exists(seedDir))
        {
            CopyDirectory(seedDir, WorkspaceDir);
            Log($"Seeded first-run workspace: {WorkspaceDir}");
        }
        File.WriteAllText(marker, DateTime.UtcNow.ToString("o"), new UTF8Encoding(false));
    }

    private static void CopyDirectory(string source, string destination)
    {
        Directory.CreateDirectory(destination);
        foreach (string file in Directory.EnumerateFiles(source, "*", SearchOption.AllDirectories))
        {
            string relative = Path.GetRelativePath(source, file);
            string target = Path.Combine(destination, relative);
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            if (!File.Exists(target)) File.Copy(file, target);
        }
    }

    private static int FindFreePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        try
        {
            return ((IPEndPoint)listener.LocalEndpoint).Port;
        }
        finally
        {
            listener.Stop();
        }
    }

    private void Log(string line)
    {
        lock (_logLock)
        {
            try { _log?.WriteLine(line); } catch { }
        }
    }

    public string ReadLogTail(int lines)
    {
        try
        {
            using var stream = new FileStream(_logPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var reader = new StreamReader(stream, Encoding.UTF8);
            var all = new List<string>();
            string? line;
            while ((line = reader.ReadLine()) != null) all.Add(line);
            int start = Math.Max(0, all.Count - Math.Max(1, lines));
            return string.Join(Environment.NewLine, all.GetRange(start, all.Count - start));
        }
        catch
        {
            return "（无法读取日志）";
        }
    }

    private static void RotateLogIfNeeded(string path)
    {
        try
        {
            if (!File.Exists(path) || new FileInfo(path).Length < 2 * 1024 * 1024) return;
            string previous = Path.Combine(Path.GetDirectoryName(path)!, "server.prev.log");
            File.Delete(previous);
            File.Move(path, previous);
        }
        catch { }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try { Log("Desktop window closed; stopping bundled backend."); } catch { }
        try
        {
            if (_node != null)
            {
                if (!_node.HasExited)
                {
                    try { _node.Kill(entireProcessTree: true); } catch { }
                    try { _node.WaitForExit(3500); } catch { }
                }
                _node.Dispose();
                _node = null;
            }
        }
        catch { }
        try { _job?.Dispose(); } catch { }
        _job = null;
        try { _http?.Dispose(); } catch { }
        _http = null;
        lock (_logLock)
        {
            try { _log?.Dispose(); } catch { }
            _log = null;
            _logStream = null;
        }
    }
}

internal sealed class MainForm : Form
{
    private readonly DesktopHost _host;
    private readonly WebView2 _webView;
    private readonly Label _loading;

    public MainForm(DesktopHost host)
    {
        _host = host;
        Text = "Potato Agent";
        Width = 1440;
        Height = 920;
        MinimumSize = new Size(960, 640);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(243, 238, 227);
        AutoScaleMode = AutoScaleMode.Dpi;
        KeyPreview = true;
        try
        {
            string iconPath = Path.Combine(AppContext.BaseDirectory, "app", "public", "favicon.svg");
            // ApplicationIcon is embedded in the exe; the form uses the executable's default icon.
        }
        catch { }

        _loading = new Label
        {
            Dock = DockStyle.Fill,
            Text = "正在启动 Potato Agent…\n\n首次启动会准备本地工作区。",
            TextAlign = ContentAlignment.MiddleCenter,
            Font = new Font("Microsoft YaHei UI", 13f, FontStyle.Regular),
            ForeColor = Color.FromArgb(62, 72, 62),
            BackColor = Color.FromArgb(243, 238, 227),
            UseMnemonic = false,
        };
        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            Visible = false,
        };
        Controls.Add(_webView);
        Controls.Add(_loading);
        _loading.BringToFront();
        Load += OnFormLoad;
        FormClosing += OnFormClosing;
        FormClosed += OnFormClosed;
        Shown += (_, _) => _loading.Focus();
    }

    private async void OnFormLoad(object? sender, EventArgs e)
    {
        try
        {
            Directory.CreateDirectory(_host.WebViewDataDir);
            CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(
                browserExecutableFolder: null,
                userDataFolder: _host.WebViewDataDir);
            await _webView.EnsureCoreWebView2Async(environment);
            ConfigureWebView(_webView.CoreWebView2);
            _webView.CoreWebView2.NavigationCompleted += OnNavigationCompleted;
            _webView.CoreWebView2.DocumentTitleChanged += (_, _) =>
            {
                string? title = _webView.CoreWebView2?.DocumentTitle;
                if (!string.IsNullOrWhiteSpace(title)) Text = title;
            };
            _webView.CoreWebView2.Navigate(_host.Url);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            MessageBox.Show(
                "没有找到 Microsoft Edge WebView2 Runtime。\n\nWindows 11 通常已经自带；如果缺失，请安装微软官方的 WebView2 Evergreen Runtime 后再启动 Potato Agent。\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703",
                "Potato Agent · 缺少 WebView2 Runtime",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            Close();
        }
        catch (Exception error)
        {
            MessageBox.Show(
                "无法打开 WebView2 窗口。\n\n" + error.Message + $"\n\n日志位置：{_host.LogPath}",
                "Potato Agent · 窗口初始化失败",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            Close();
        }
    }

    private void ConfigureWebView(CoreWebView2 core)
    {
        var settings = core.Settings;
        settings.IsStatusBarEnabled = false;
        settings.AreDevToolsEnabled = false;
        settings.IsZoomControlEnabled = true;
        settings.AreDefaultScriptDialogsEnabled = true;
        settings.AreDefaultContextMenusEnabled = true;
        settings.AreBrowserAcceleratorKeysEnabled = true;
        settings.IsWebMessageEnabled = false;
        settings.IsBuiltInErrorPageEnabled = true;

        core.NewWindowRequested += (_, args) =>
        {
            args.Handled = true;
            try
            {
                if (Uri.TryCreate(args.Uri, UriKind.Absolute, out Uri? uri) &&
                    (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
                {
                    Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
                }
            }
            catch { }
        };
    }

    private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (e.IsSuccess)
        {
            _webView.Visible = true;
            _webView.BringToFront();
            _loading.Visible = false;
            return;
        }
        if (!_webView.Visible)
        {
            _loading.Text = "页面加载失败。\n\n" + e.WebErrorStatus + $"\n\n请查看日志：{_host.LogPath}";
        }
    }

    private void OnFormClosing(object? sender, FormClosingEventArgs e)
    {
        _host.Dispose();
    }

    private void OnFormClosed(object? sender, FormClosedEventArgs e)
    {
        try { _webView.Dispose(); } catch { }
        _loading.Dispose();
    }
}

internal sealed class ProcessJob : IDisposable
{
    private const int JobObjectExtendedLimitInformation = 9;
    private const uint JobObjectLimitKillOnJobClose = 0x2000;
    private IntPtr _handle;

    [StructLayout(LayoutKind.Sequential)]
    private struct JobObjectBasicLimitInformation
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobObjectExtendedLimitInformationStruct
    {
        public JobObjectBasicLimitInformation BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr jobAttributes, string? name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(
        IntPtr job, int infoClass, ref JobObjectExtendedLimitInformationStruct info, uint infoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    public ProcessJob()
    {
        try
        {
            _handle = CreateJobObject(IntPtr.Zero, null);
            if (_handle == IntPtr.Zero) return;
            var info = new JobObjectExtendedLimitInformationStruct();
            info.BasicLimitInformation.LimitFlags = JobObjectLimitKillOnJobClose;
            SetInformationJobObject(_handle, JobObjectExtendedLimitInformation, ref info,
                (uint)Marshal.SizeOf<JobObjectExtendedLimitInformationStruct>());
        }
        catch
        {
            _handle = IntPtr.Zero;
        }
    }

    public void Add(Process process)
    {
        if (_handle == IntPtr.Zero) return;
        try { AssignProcessToJobObject(_handle, process.Handle); } catch { }
    }

    public void Dispose()
    {
        if (_handle == IntPtr.Zero) return;
        try { CloseHandle(_handle); } catch { }
        _handle = IntPtr.Zero;
    }
}
