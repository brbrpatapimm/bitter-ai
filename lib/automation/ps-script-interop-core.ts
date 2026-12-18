export const CSHARP_INTEROP_CORE = `using System;
using System.Runtime.InteropServices;
using System.Text;
public class BitterAppControlV6 {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public InputUnion u;
  }
  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT pt);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT pt);
  [DllImport("user32.dll")] public static extern IntPtr ChildWindowFromPointEx(IntPtr hwndParent, POINT pt, uint uFlags);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  public static void EnableDpiAwareness() {
    try {
      SetProcessDpiAwarenessContext(new IntPtr(-4));
    } catch {
      try { SetProcessDPIAware(); } catch {}
    }
  }

  public static RECT GetVirtualScreenRect() {
    int vx = GetSystemMetrics(76);
    int vy = GetSystemMetrics(77);
    int vw = GetSystemMetrics(78);
    int vh = GetSystemMetrics(79);
    if (vw <= 0) vw = GetSystemMetrics(0);
    if (vh <= 0) vh = GetSystemMetrics(1);
    if (vw <= 0) vw = 1920;
    if (vh <= 0) vh = 1080;
    RECT r = new RECT();
    r.Left = vx;
    r.Top = vy;
    r.Right = vx + vw;
    r.Bottom = vy + vh;
    return r;
  }

  public static POINT GetPrimaryScreenSize() {
    int pw = GetSystemMetrics(0);
    int ph = GetSystemMetrics(1);
    if (pw <= 0) pw = 1920;
    if (ph <= 0) ph = 1080;
    POINT p = new POINT();
    p.X = pw;
    p.Y = ph;
    return p;
  }

  public static string GetForegroundTitle() {
    IntPtr fg = GetForegroundWindow();
    if (fg == IntPtr.Zero) return "";
    StringBuilder sb = new StringBuilder(512);
    GetWindowText(fg, sb, sb.Capacity);
    return sb.ToString();
  }

  public static string CheckKillSwitch(int expectedX, int expectedY, bool checkManualMove) {
    if ((GetAsyncKeyState(0x1B) & 0x8000) != 0) {
      return "esc_pressed";
    }
    POINT cur;
    if (GetCursorPos(out cur)) {
      if (cur.X >= 0 && cur.X <= 4 && cur.Y >= 0 && cur.Y <= 4) {
        return "corner_failsafe";
      }
      if (checkManualMove && (Math.Abs(cur.X - expectedX) > 38 || Math.Abs(cur.Y - expectedY) > 38)) {
        return "manual_mouse_override";
      }
    }
    return "ok";
  }

  public static void MoveCursorAbsolute(int x, int y) {
    SetCursorPos(x, y);
    RECT vr = GetVirtualScreenRect();
    int vw = Math.Max(1, vr.Right - vr.Left - 1);
    int vh = Math.Max(1, vr.Bottom - vr.Top - 1);
    int absX = (int)Math.Round(((double)(x - vr.Left) * 65535.0) / (double)vw);
    int absY = (int)Math.Round(((double)(y - vr.Top) * 65535.0) / (double)vh);
    absX = Math.Max(0, Math.Min(65535, absX));
    absY = Math.Max(0, Math.Min(65535, absY));
    INPUT[] inp = new INPUT[1];
    inp[0].type = 0;
    inp[0].u.mi.dx = absX;
    inp[0].u.mi.dy = absY;
    inp[0].u.mi.dwFlags = 0x0001u | 0x8000u | 0x4000u;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static string SmoothMoveMouse(int targetX, int targetY, int durationMs) {
    POINT start;
    if (!GetCursorPos(out start)) {
      start.X = targetX;
      start.Y = targetY;
    }
    string initCheck = CheckKillSwitch(start.X, start.Y, false);
    if (initCheck != "ok") return initCheck;

    double dist = Math.Sqrt(Math.Pow(targetX - start.X, 2) + Math.Pow(targetY - start.Y, 2));
    int steps = Math.Max(8, Math.Min(32, (int)Math.Round(dist / 28.0)));
    int clampedDur = Math.Max(80, Math.Min(1500, durationMs));
    int stepDelay = Math.Max(6, clampedDur / steps);

    int lastX = start.X;
    int lastY = start.Y;
    for (int i = 1; i <= steps; i++) {
      string ks = CheckKillSwitch(lastX, lastY, true);
      if (ks != "ok") return ks;

      double t = (double)i / (double)steps;
      double ease = t < 0.5 ? 4.0 * t * t * t : 1.0 - Math.Pow(-2.0 * t + 2.0, 3) / 2.0;
      int nx = (i == steps) ? targetX : (int)Math.Round(start.X + (targetX - start.X) * ease);
      int ny = (i == steps) ? targetY : (int)Math.Round(start.Y + (targetY - start.Y) * ease);
      MoveCursorAbsolute(nx, ny);
      lastX = nx;
      lastY = ny;
      System.Threading.Thread.Sleep(stepDelay);
    }
    return CheckKillSwitch(targetX, targetY, true);
  }

  public static void SendMouseButtonFlag(string button, bool isDown) {
    uint flag;
    if (button == "right") flag = isDown ? 0x0008u : 0x0010u;
    else if (button == "middle") flag = isDown ? 0x0020u : 0x0040u;
    else flag = isDown ? 0x0002u : 0x0004u;
    INPUT[] inp = new INPUT[1];
    inp[0].type = 0;
    inp[0].u.mi.dwFlags = flag;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static string SendMouseClickSmooth(int screenX, int screenY, string button, int durationMs) {
    string moveRes = SmoothMoveMouse(screenX, screenY, durationMs);
    if (moveRes != "ok") return moveRes;
    System.Threading.Thread.Sleep(65);
    string preClickKs = CheckKillSwitch(screenX, screenY, true);
    if (preClickKs != "ok") return preClickKs;

    int clicks = button == "triple" ? 3 : (button == "double" ? 2 : 1);
    string btnName = (button == "right" || button == "middle") ? button : "left";
    for (int i = 0; i < clicks; i++) {
      SendMouseButtonFlag(btnName, true);
      System.Threading.Thread.Sleep(45);
      SendMouseButtonFlag(btnName, false);
      if (i < clicks - 1) System.Threading.Thread.Sleep(55);
    }
    return "ok";
  }

  public static string SmoothDragMouse(int fromX, int fromY, int toX, int toY, string button, int durationMs) {
    string moveStart = SmoothMoveMouse(fromX, fromY, Math.Max(80, durationMs / 2));
    if (moveStart != "ok") return moveStart;
    System.Threading.Thread.Sleep(25);
    string ksBefore = CheckKillSwitch(fromX, fromY, true);
    if (ksBefore != "ok") return ksBefore;

    string btnName = (button == "right" || button == "middle") ? button : "left";
    SendMouseButtonFlag(btnName, true);
    System.Threading.Thread.Sleep(45);
    try {
      string moveDrag = SmoothMoveMouse(toX, toY, Math.Max(120, durationMs));
      if (moveDrag != "ok") return moveDrag;
      System.Threading.Thread.Sleep(35);
      return CheckKillSwitch(toX, toY, true);
    } finally {
      SendMouseButtonFlag(btnName, false);
    }
  }

  public static string SendMouseWheelSmooth(int screenX, int screenY, int delta, bool horizontal, int durationMs) {
    string moveRes = SmoothMoveMouse(screenX, screenY, Math.Max(80, durationMs / 2));
    if (moveRes != "ok") return moveRes;
    System.Threading.Thread.Sleep(15);
    string ks = CheckKillSwitch(screenX, screenY, true);
    if (ks != "ok") return ks;
    INPUT[] inp = new INPUT[1];
    inp[0].type = 0;
    inp[0].u.mi.dwFlags = horizontal ? 0x1000u : 0x0800u;
    inp[0].u.mi.mouseData = unchecked((uint)delta);
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    return "ok";
  }
`;
