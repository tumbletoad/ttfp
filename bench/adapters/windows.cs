// The native half of the Windows adapter, compiled by windows.ps1. It answers one request per
// connection on a named pipe, so the adapter can ask synchronously, in about a millisecond:
// the core's interface reads processes and the display without awaiting. While it serves it
// holds the display awake. It exits when its stdin closes, that is when the adapter's Node
// process ends.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class BenchHelper {
    // ------------------------------------------------------------------ the server

    public static void Serve(string pipeName, Func<string, string> fallback) {
        // ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED for as long as this thread lives.
        SetThreadExecutionState(0x80000003);
        // Every coordinate in device pixels, whatever the display's scale.
        SetThreadDpiAwarenessContext(new IntPtr(-4)); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
        NvmlOpen();
        new Thread(() => { while (Console.In.ReadLine() != null) { } Environment.Exit(0); }) { IsBackground = true }.Start();
        while (true) {
            using (var pipe = new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte)) {
                pipe.WaitForConnection();
                try {
                    var request = ReadLine(pipe);
                    string reply;
                    try { reply = "{\"ok\":true,\"result\":" + Handle(request, fallback) + "}"; }
                    catch (Exception e) { reply = "{\"ok\":false,\"error\":" + Str(e.Message) + "}"; }
                    var bytes = Encoding.UTF8.GetBytes(reply + "\n");
                    pipe.Write(bytes, 0, bytes.Length);
                    pipe.Flush();
                    pipe.WaitForPipeDrain();
                } catch (IOException) { }
            }
        }
    }

    static string ReadLine(Stream s) {
        var b = new List<byte>();
        for (int c; (c = s.ReadByte()) >= 0 && c != '\n';) b.Add((byte)c);
        return Encoding.UTF8.GetString(b.ToArray()).Trim();
    }

    static string Handle(string request, Func<string, string> fallback) {
        var a = request.Split(' ');
        switch (a[0]) {
            case "ping": return "{\"pid\":" + System.Diagnostics.Process.GetCurrentProcess().Id + "}";
            case "procs": return Processes();
            case "display": return Displays();
            case "env": return Env();
            case "load": return Load();
            case "power": return Power();
            case "windows": return Windows(uint.Parse(a[1]));
            case "covers": return Covers(long.Parse(a[1]));
            case "foreground": return Foreground();
            case "input": return Obj("input", Num(LastInput()));
            case "focus": return Focus(long.Parse(a[1]));
            case "refocus": return Refocus(long.Parse(a[1]), uint.Parse(a[2]));
            case "close": return PostMessage(new IntPtr(long.Parse(a[1])), 0x0010, IntPtr.Zero, IntPtr.Zero) ? "true" : "false";
            case "suspend": return Suspend(uint.Parse(a[1]), true);
            case "resume": return Suspend(uint.Parse(a[1]), false);
            case "clock": return "{\"qpc\":" + Qpc() + ",\"qpcHz\":" + QpcHz() + ",\"unixMs\":" + Num(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) + "}";
            default: return fallback(request);
        }
    }

    // ------------------------------------------------------------------ JSON, by hand

    static string Str(string s) {
        if (s == null) return "null";
        var b = new StringBuilder("\"");
        foreach (var c in s) {
            if (c == '"' || c == '\\') b.Append('\\').Append(c);
            else if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }
    static string Num(double v) { return double.IsNaN(v) || double.IsInfinity(v) ? "null" : v.ToString("R", CultureInfo.InvariantCulture); }
    static string Num(long v) { return v.ToString(CultureInfo.InvariantCulture); }
    static string Obj(params string[] kv) {
        var parts = new List<string>();
        for (int i = 0; i + 1 < kv.Length; i += 2) if (kv[i + 1] != null) parts.Add(Str(kv[i]) + ":" + kv[i + 1]);
        return "{" + string.Join(",", parts) + "}";
    }

    // ------------------------------------------------------------------ processes

    [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int cls, IntPtr buf, int len, out int ret);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, IntPtr buf, int len, out int ret);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr h);
    [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr h);

    static string Suspend(uint pid, bool suspend) {
        IntPtr h = OpenProcess(0x0800, false, pid); // PROCESS_SUSPEND_RESUME
        if (h == IntPtr.Zero) throw new Exception("cannot open process " + pid);
        try {
            int st = suspend ? NtSuspendProcess(h) : NtResumeProcess(h);
            if (st != 0) throw new Exception((suspend ? "NtSuspendProcess" : "NtResumeProcess") + " status 0x" + st.ToString("x"));
            return "true";
        } finally { CloseHandle(h); }
    }

    static readonly Dictionary<string, string> commands = new Dictionary<string, string>();

    // Every process with its CPU time from the kernel's own accounting, as Task Manager reads
    // it: SystemProcessInformation needs no access to the process, so DWM is included.
    static string Processes() {
        int len = 1 << 20, ret;
        IntPtr buf;
        while (true) {
            buf = Marshal.AllocHGlobal(len);
            int status = NtQuerySystemInformation(5, buf, len, out ret);
            if (status == 0) break;
            Marshal.FreeHGlobal(buf);
            if (status != unchecked((int)0xC0000004)) throw new Exception("NtQuerySystemInformation " + status.ToString("x"));
            len = Math.Max(len * 2, ret + 65536);
        }
        var list = new List<string>();
        var alive = new HashSet<string>();
        try {
            for (int off = 0; ; ) {
                IntPtr p = buf + off;
                long privateWs = Marshal.ReadInt64(p, 8);
                long create = Marshal.ReadInt64(p, 32);
                long user = Marshal.ReadInt64(p, 40);
                long kernel = Marshal.ReadInt64(p, 48);
                int nameLen = Marshal.ReadInt16(p, 56) & 0xffff;
                IntPtr nameBuf = Marshal.ReadIntPtr(p, 64);
                long pid = Marshal.ReadIntPtr(p, 80).ToInt64();
                long ppid = Marshal.ReadIntPtr(p, 88).ToInt64();
                long privateBytes = Marshal.ReadIntPtr(p, 200).ToInt64();
                int threads = Marshal.ReadInt32(p, 4);
                // Stopped: every thread waits with the reason Suspended (state 5, reason 5).
                // The thread array follows the 256-byte process entry, 80 bytes a thread.
                bool stopped = threads > 0;
                for (int t = 0; t < threads && stopped; t++) {
                    IntPtr th = p + 256 + t * 80;
                    if (Marshal.ReadInt32(th, 68) != 5 || Marshal.ReadInt32(th, 72) != 5) stopped = false;
                }
                string name = nameBuf == IntPtr.Zero ? (pid == 0 ? "Idle" : "") : Marshal.PtrToStringUni(nameBuf, nameLen / 2);
                string key = pid + ":" + create;
                alive.Add(key);
                string cmd;
                if (!commands.TryGetValue(key, out cmd)) commands[key] = cmd = CommandLine((uint)pid);
                list.Add("{\"pid\":" + pid + ",\"ppid\":" + ppid + ",\"name\":" + Str(name) + ",\"cpu100ns\":" + Num(user + kernel) +
                    ",\"start\":" + Str(create.ToString()) + ",\"stopped\":" + (stopped ? "true" : "false") +
                    ",\"privateWs\":" + Num(privateWs) + ",\"privateBytes\":" + Num(privateBytes) + ",\"cmd\":" + Str(cmd) + "}");
                int next = Marshal.ReadInt32(p, 0);
                if (next == 0) break;
                off += next;
            }
        } finally { Marshal.FreeHGlobal(buf); }
        foreach (var k in new List<string>(commands.Keys)) if (!alive.Contains(k)) commands.Remove(k);
        return "{\"qpc\":" + Qpc() + ",\"qpcHz\":" + QpcHz() + ",\"procs\":[" + string.Join(",", list) + "]}";
    }

    // The command line, where this account may query the process; null otherwise.
    static string CommandLine(uint pid) {
        if (pid == 0 || pid == 4) return null;
        IntPtr h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (h == IntPtr.Zero) return null;
        try {
            int ret;
            IntPtr buf = Marshal.AllocHGlobal(65536);
            try {
                if (NtQueryInformationProcess(h, 60, buf, 65536, out ret) != 0) return null; // ProcessCommandLineInformation
                int n = Marshal.ReadInt16(buf, 0) & 0xffff;
                return Marshal.PtrToStringUni(Marshal.ReadIntPtr(buf, 8), n / 2);
            } finally { Marshal.FreeHGlobal(buf); }
        } finally { CloseHandle(h); }
    }

    [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);

    // The whole machine's busy and total CPU time so far, 100 ns summed over logical processors.
    static string Load() {
        long idle, kernel, user;
        GetSystemTimes(out idle, out kernel, out user);
        return Obj("qpc", Num(Qpc()), "qpcHz", Num(QpcHz()), "busy", Num(kernel + user - idle), "total", Num(kernel + user), "cores", Num(Environment.ProcessorCount));
    }

    [DllImport("kernel32.dll")] static extern bool QueryPerformanceCounter(out long c);
    [DllImport("kernel32.dll")] static extern bool QueryPerformanceFrequency(out long f);
    static long Qpc() { long c; QueryPerformanceCounter(out c); return c; }
    static long QpcHz() { long f; QueryPerformanceFrequency(out f); return f; }

    // ------------------------------------------------------------------ windows

    public struct RECT { public int Left, Top, Right, Bottom; }
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);

    // The window's visible frame: DWM's extended frame bounds leave out the invisible resize
    // borders that GetWindowRect counts.
    static RECT Frame(IntPtr h) {
        RECT r;
        if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(h, out r);
        return r;
    }

    static bool Cloaked(IntPtr h) { int v; return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0; }

    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);

    static string Describe(IntPtr h) {
        uint pid; GetWindowThreadProcessId(h, out pid);
        var t = new StringBuilder(256); GetWindowText(h, t, 256);
        var c = new StringBuilder(256); GetClassName(h, c, 256);
        var r = Frame(h);
        uint dpi = 96, dy;
        GetDpiForMonitor(MonitorFromWindow(h, 2), 0, out dpi, out dy); // MONITOR_DEFAULTTONEAREST, MDT_EFFECTIVE_DPI
        return Obj("id", Num(h.ToInt64()), "pid", Num(pid), "title", Str(t.ToString()), "cls", Str(c.ToString()),
            "x", Num(r.Left), "y", Num(r.Top), "w", Num(r.Right - r.Left), "h", Num(r.Bottom - r.Top), "dpi", Num(dpi),
            "minimized", IsIconic(h) ? "true" : "false", "foreground", GetForegroundWindow() == h ? "true" : "false");
    }

    // The visible, uncloaked top-level windows of a process, in z-order from the top.
    static string Windows(uint pid) {
        var list = new List<string>();
        EnumWindows((h, l) => {
            uint p; GetWindowThreadProcessId(h, out p);
            if (p == pid && IsWindowVisible(h) && !Cloaked(h)) list.Add(Describe(h));
            return true;
        }, IntPtr.Zero);
        return "[" + string.Join(",", list) + "]";
    }

    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);

    static string Owner(IntPtr h) {
        uint pid; GetWindowThreadProcessId(h, out pid);
        try { return System.Diagnostics.Process.GetProcessById((int)pid).ProcessName + ".exe"; } catch { return "pid " + pid; }
    }

    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
    struct LASTINPUTINFO { public uint cbSize, dwTime; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO i);
    static uint LastInput() { var i = new LASTINPUTINFO { cbSize = 8 }; GetLastInputInfo(ref i); return i.dwTime; }

    static uint ForegroundPid() {
        uint pid = 0; var fg = GetForegroundWindow();
        if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out pid);
        return pid;
    }

    // The window that has the focus and the time of the last input, read before the
    // benchmark's window opens, for Refocus.
    static string Foreground() {
        var fg = GetForegroundWindow();
        return Obj("hwnd", Num(fg.ToInt64()), "owner", fg == IntPtr.Zero ? "null" : Str(Owner(fg)), "input", Num(LastInput()));
    }

    // Asks for the focus for the window, once, as it opens. Windows grants it only while the
    // foreground lock allows, as when no one has used the machine for a while.
    static string Focus(long hwnd) {
        var target = new IntPtr(hwnd);
        SetForegroundWindow(target);
        uint mine; GetWindowThreadProcessId(target, out mine);
        return Obj("granted", ForegroundPid() == mine ? "true" : "false");
    }

    // Gives the focus back to the window Foreground read, only if no one has used
    // the keyboard or mouse since: then every change of focus since was the benchmark's.
    static string Refocus(long prevHwnd, uint input) {
        var prev = new IntPtr(prevHwnd);
        string why = null;
        if (LastInput() != input) why = "the machine was used since";
        else if (prev == IntPtr.Zero || !IsWindow(prev)) why = "the window that had it is gone";
        else if (GetForegroundWindow() != prev) SetForegroundWindow(prev);
        return Obj("restored", why == null && GetForegroundWindow() == prev ? "true" : "false", "why", Str(why));
    }

    // Reads, without changing anything, the parts of the window that visible windows of other
    // processes above it hide, and whether its process has the focus.
    static string Covers(long hwnd) {
        var target = new IntPtr(hwnd);
        uint mine; GetWindowThreadProcessId(target, out mine);
        var tr = Frame(target);
        var covered = new List<string>();
        EnumWindows((h, l) => {
            if (h == target) return false;
            uint p; GetWindowThreadProcessId(h, out p);
            if (p == mine || !IsWindowVisible(h) || IsIconic(h) || Cloaked(h)) return true;
            var r = Frame(h);
            int x0 = Math.Max(r.Left, tr.Left), y0 = Math.Max(r.Top, tr.Top), x1 = Math.Min(r.Right, tr.Right), y1 = Math.Min(r.Bottom, tr.Bottom);
            if (x1 > x0 && y1 > y0) {
                var c = new StringBuilder(256); GetClassName(h, c, 256);
                covered.Add(Obj("owner", Str(Owner(h)), "cls", Str(c.ToString()), "x", Num(x0), "y", Num(y0), "w", Num(x1 - x0), "h", Num(y1 - y0)));
            }
            return true;
        }, IntPtr.Zero);
        var fg = GetForegroundWindow();
        return "{\"covered\":[" + string.Join(",", covered) + "],\"foreground\":" + (ForegroundPid() == mine ? "true" : "false") +
            ",\"foregroundOwner\":" + (fg == IntPtr.Zero ? "null" : Str(Owner(fg))) + "}";
    }

    // ------------------------------------------------------------------ displays and session

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DEVMODE {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
        public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra;
        public int dmFields, dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
        public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
        public short dmLogPixels;
        public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
        public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DISPLAY_DEVICE {
        public int cb;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
        public int StateFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
    }
    public struct POINT { public int X, Y; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplayDevices(string dev, uint i, ref DISPLAY_DEVICE d, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE m);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT p, uint flags);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr m, int type, out uint x, out uint y);

    [DllImport("dwmapi.dll")] static extern int DwmGetCompositionTimingInfo(IntPtr h, IntPtr info);

    // The primary display's refresh rate as DWM composes to it, a ratio such as 59.94; null
    // where DWM gives none. DWM_TIMING_INFO is 292 bytes, packed, with the ratio at offset 4.
    static double CompositionHz() {
        IntPtr buf = Marshal.AllocHGlobal(512);
        try {
            for (int i = 0; i < 512; i += 4) Marshal.WriteInt32(buf, i, 0);
            Marshal.WriteInt32(buf, 0, 292);
            if (DwmGetCompositionTimingInfo(IntPtr.Zero, buf) != 0) return double.NaN;
            uint num = (uint)Marshal.ReadInt32(buf, 4), den = (uint)Marshal.ReadInt32(buf, 8);
            return den == 0 ? double.NaN : (double)num / den;
        } finally { Marshal.FreeHGlobal(buf); }
    }

    // Every attached display: name, primary, position and size in pixels, refresh rate, DPI.
    static string Displays() {
        var list = new List<string>();
        for (uint i = 0; ; i++) {
            var d = new DISPLAY_DEVICE(); d.cb = Marshal.SizeOf(d);
            if (!EnumDisplayDevices(null, i, ref d, 0)) break;
            if ((d.StateFlags & 1) == 0) continue;
            var m = new DEVMODE(); m.dmSize = (short)Marshal.SizeOf(m);
            if (!EnumDisplaySettings(d.DeviceName, -1, ref m)) continue;
            uint dx = 96, dy;
            var mon = MonitorFromPoint(new POINT { X = m.dmPositionX, Y = m.dmPositionY }, 2);
            GetDpiForMonitor(mon, 0, out dx, out dy);
            list.Add(Obj("name", Str(d.DeviceName), "primary", (d.StateFlags & 4) != 0 ? "true" : "false",
                "x", Num(m.dmPositionX), "y", Num(m.dmPositionY), "w", Num(m.dmPelsWidth), "h", Num(m.dmPelsHeight),
                "hz", Num(m.dmDisplayFrequency), "dwmHz", (d.StateFlags & 4) != 0 ? Num(CompositionHz()) : "null", "dpi", Num(dx)));
        }
        return "[" + string.Join(",", list) + "]";
    }

    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, out int v, uint flags);
    [DllImport("powrprof.dll")] static extern uint PowerGetActiveScheme(IntPtr root, out IntPtr guid);
    [DllImport("powrprof.dll")] static extern uint PowerReadFriendlyName(IntPtr root, IntPtr scheme, IntPtr sub, IntPtr setting, IntPtr buf, ref uint size);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);

    static string Env() {
        // The input desktop cannot be opened while the session is locked (it is Winlogon's).
        IntPtr desk = OpenInputDesktop(0, false, 0x0100); // DESKTOP_SWITCHDESKTOP
        bool locked = desk == IntPtr.Zero;
        if (!locked) CloseDesktop(desk);
        int saver; SystemParametersInfo(0x0072, 0, out saver, 0); // SPI_GETSCREENSAVERRUNNING
        string plan = null;
        IntPtr g;
        if (PowerGetActiveScheme(IntPtr.Zero, out g) == 0) {
            uint size = 1024; IntPtr name = Marshal.AllocHGlobal(1024);
            if (PowerReadFriendlyName(IntPtr.Zero, g, IntPtr.Zero, IntPtr.Zero, name, ref size) == 0) plan = Marshal.PtrToStringUni(name);
            Marshal.FreeHGlobal(name); LocalFree(g);
        }
        object hags = Microsoft.Win32.Registry.GetValue(@"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\GraphicsDrivers", "HwSchMode", null);
        return Obj("locked", locked ? "true" : "false", "screenSaver", saver != 0 ? "true" : "false", "powerPlan", Str(plan),
            "hags", hags == null ? "null" : Num(Convert.ToInt64(hags)), "nvml", gpu != IntPtr.Zero ? "true" : "false", "nvmlError", Str(nvmlError));
    }

    // ------------------------------------------------------------------ power and the GPU

    [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern int PdhOpenQuery(string src, IntPtr user, out IntPtr q);
    [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern int PdhAddEnglishCounter(IntPtr q, string path, IntPtr user, out IntPtr c);
    [DllImport("pdh.dll")] static extern int PdhCollectQueryData(IntPtr q);
    [StructLayout(LayoutKind.Sequential)] struct PDH_RAW_COUNTER { public uint CStatus, TimeLow, TimeHigh; public long FirstValue, SecondValue; public uint MultiCount; }
    [DllImport("pdh.dll")] static extern int PdhGetRawCounterValue(IntPtr c, out uint type, out PDH_RAW_COUNTER v);
    static IntPtr pdh = IntPtr.Zero, pdhEnergy, pdhTime;

    // The processor package's energy (picowatt-hours) and the Energy Meter's clock (ms), from
    // the Energy Meter counters the inbox processor driver provides; null where there are none.
    static string Package() {
        if (pdh == IntPtr.Zero) {
            if (PdhOpenQuery(null, IntPtr.Zero, out pdh) != 0) { pdh = IntPtr.Zero; return "null"; }
            PdhAddEnglishCounter(pdh, @"\Energy Meter(RAPL_Package0_PKG)\Energy", IntPtr.Zero, out pdhEnergy);
            PdhAddEnglishCounter(pdh, @"\Energy Meter(RAPL_Package0_PKG)\Time", IntPtr.Zero, out pdhTime);
        }
        if (PdhCollectQueryData(pdh) != 0) return "null";
        uint t; PDH_RAW_COUNTER e, ms;
        if (PdhGetRawCounterValue(pdhEnergy, out t, out e) != 0 || e.CStatus > 1) return "null";
        if (PdhGetRawCounterValue(pdhTime, out t, out ms) != 0 || ms.CStatus > 1) return "null";
        return Obj("pWh", Num(e.FirstValue), "ms", Num(ms.FirstValue));
    }

    [DllImport("nvml.dll")] static extern int nvmlInit_v2();
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetHandleByIndex_v2(uint i, out IntPtr dev);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetTotalEnergyConsumption(IntPtr dev, out ulong mj);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetPowerUsage(IntPtr dev, out uint mw);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetTemperature(IntPtr dev, int sensor, out uint c);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetFanSpeed(IntPtr dev, out uint pct);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetCurrentClocksThrottleReasons(IntPtr dev, out ulong reasons);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetClockInfo(IntPtr dev, int type, out uint mhz);
    struct Util { public uint gpu, memory; }
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetUtilizationRates(IntPtr dev, out Util u);
    static IntPtr gpu = IntPtr.Zero;
    static string nvmlError = null;

    static void NvmlOpen() {
        try {
            int e = nvmlInit_v2();
            if (e == 0) e = nvmlDeviceGetHandleByIndex_v2(0, out gpu);
            if (e != 0) { gpu = IntPtr.Zero; nvmlError = "NVML error " + e; }
        } catch (Exception ex) { nvmlError = ex.Message; }
    }

    // One sample of every power and GPU reading there is. The board's energy counter (mJ) is
    // NVIDIA's; the rest reads 0 or is left out on a machine without it.
    static string Power() {
        var parts = new List<string> { "\"qpc\":" + Qpc(), "\"qpcHz\":" + QpcHz(), "\"package\":" + Package() };
        if (gpu != IntPtr.Zero) {
            ulong u64; uint u32; Util util;
            if (nvmlDeviceGetTotalEnergyConsumption(gpu, out u64) == 0) parts.Add("\"gpuEnergyMJ\":" + u64);
            if (nvmlDeviceGetPowerUsage(gpu, out u32) == 0) parts.Add("\"gpuW\":" + Num(u32 / 1000.0));
            if (nvmlDeviceGetTemperature(gpu, 0, out u32) == 0) parts.Add("\"gpuTempC\":" + u32);
            if (nvmlDeviceGetFanSpeed(gpu, out u32) == 0) parts.Add("\"gpuFanPct\":" + u32);
            if (nvmlDeviceGetCurrentClocksThrottleReasons(gpu, out u64) == 0) parts.Add("\"gpuReasons\":" + u64);
            if (nvmlDeviceGetClockInfo(gpu, 0, out u32) == 0) parts.Add("\"gpuClockMHz\":" + u32);
            if (nvmlDeviceGetUtilizationRates(gpu, out util) == 0) parts.Add("\"gpuUtilPct\":" + util.gpu);
        }
        return "{" + string.Join(",", parts) + "}";
    }

    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
}
