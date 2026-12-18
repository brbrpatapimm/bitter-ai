export const CSHARP_INTEROP_INPUT = `
  public static bool ForceFocus(IntPtr target) {
    if (target == IntPtr.Zero) return false;
    if (IsIconic(target)) {
      ShowWindow(target, 9);
      System.Threading.Thread.Sleep(90);
    }
    if (GetForegroundWindow() == target) return true;
    IntPtr fg = GetForegroundWindow();
    uint pid;
    uint curThread = GetCurrentThreadId();
    uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out pid) : 0;
    uint targetThread = GetWindowThreadProcessId(target, out pid);
    bool attachedFg = false;
    bool attachedTarget = false;
    try {
      if (fgThread != 0 && fgThread != curThread) attachedFg = AttachThreadInput(curThread, fgThread, true);
      if (targetThread != 0 && targetThread != curThread) attachedTarget = AttachThreadInput(curThread, targetThread, true);
      SendVk(0x12, false);
      SendVk(0x12, true);
      SwitchToThisWindow(target, true);
      BringWindowToTop(target);
      SetForegroundWindow(target);
    } finally {
      if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
      if (attachedFg) AttachThreadInput(curThread, fgThread, false);
    }
    for (int i = 0; i < 6; i++) {
      if (GetForegroundWindow() == target) return true;
      System.Threading.Thread.Sleep(20);
    }
    return GetForegroundWindow() == target;
  }

  public static void SendMouseClick(int screenX, int screenY, string button) {
    SetCursorPos(screenX, screenY);
    System.Threading.Thread.Sleep(20);
    uint down = button == "right" ? 0x0008u : (button == "middle" ? 0x0020u : 0x0002u);
    uint up   = button == "right" ? 0x0010u : (button == "middle" ? 0x0040u : 0x0004u);
    int clicks = button == "triple" ? 3 : (button == "double" ? 2 : 1);
    for (int i = 0; i < clicks; i++) {
      INPUT[] inp = new INPUT[2];
      inp[0].type = 0; inp[0].u.mi.dwFlags = down;
      inp[1].type = 0; inp[1].u.mi.dwFlags = up;
      SendInput(2, inp, Marshal.SizeOf(typeof(INPUT)));
      if (i < clicks - 1) System.Threading.Thread.Sleep(40);
    }
  }

  public static void SendMouseWheel(int screenX, int screenY, int delta) {
    SetCursorPos(screenX, screenY);
    System.Threading.Thread.Sleep(15);
    INPUT[] inp = new INPUT[1];
    inp[0].type = 0;
    inp[0].u.mi.dwFlags = 0x0800u;
    inp[0].u.mi.mouseData = unchecked((uint)delta);
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void SendVk(ushort vk, bool keyUp) {
    INPUT[] inp = new INPUT[1];
    inp[0].type = 1;
    inp[0].u.ki.wVk = vk;
    inp[0].u.ki.dwFlags = keyUp ? 0x0002u : 0u;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void SendVkTap(ushort vk) {
    SendVk(vk, false);
    System.Threading.Thread.Sleep(15);
    SendVk(vk, true);
  }

  public static void SendUnicodeText(string text) {
    if (string.IsNullOrEmpty(text)) return;
    foreach (char ch in text) {
      INPUT[] inp = new INPUT[2];
      inp[0].type = 1; inp[0].u.ki.wScan = ch; inp[0].u.ki.dwFlags = 0x0004u;
      inp[1].type = 1; inp[1].u.ki.wScan = ch; inp[1].u.ki.dwFlags = 0x0004u | 0x0002u;
      SendInput(2, inp, Marshal.SizeOf(typeof(INPUT)));
    }
  }

  public static bool PostBackgroundClick(IntPtr rootHwnd, int screenX, int screenY, string button) {
    POINT pt = new POINT { X = screenX, Y = screenY };
    if (!ScreenToClient(rootHwnd, ref pt)) return false;
    IntPtr target = ChildWindowFromPointEx(rootHwnd, pt, 0x0001 | 0x0002);
    if (target == IntPtr.Zero) target = rootHwnd;
    POINT childPt = new POINT { X = screenX, Y = screenY };
    ScreenToClient(target, ref childPt);
    IntPtr lParam = (IntPtr)((childPt.Y << 16) | (childPt.X & 0xFFFF));
    uint down = button == "right" ? 0x0204u : 0x0201u;
    uint up   = button == "right" ? 0x0205u : 0x0202u;
    IntPtr wDown = button == "right" ? (IntPtr)0x0002 : (IntPtr)0x0001;
    PostMessage(target, down, wDown, lParam);
    System.Threading.Thread.Sleep(18);
    PostMessage(target, up, IntPtr.Zero, lParam);
    return true;
  }
}
`;
