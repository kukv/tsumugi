// 一時の試し。マージ前に消す
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class P {
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; public override string ToString() { return "(" + L + "," + T + ")-(" + R + "," + B + ")"; } }
  [StructLayout(LayoutKind.Sequential)] struct KI { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MI { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct U { [FieldOffset(0)] public MI mi; [FieldOffset(0)] public KI ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public U u; }
  [StructLayout(LayoutKind.Sequential)] struct TBX { public int size; public RECT bar; [MarshalAs(UnmanagedType.ByValArray, SizeConst = 6)] public uint[] state; [MarshalAs(UnmanagedType.ByValArray, SizeConst = 6)] public RECT[] rects; }
  [StructLayout(LayoutKind.Sequential)] struct GUI { public int size, flags; public IntPtr active, focus, capture, menu, move, caret; public RECT rc; }
  [DllImport("user32")] static extern bool GetGUIThreadInfo(uint t, ref GUI g);
  delegate bool Enum(IntPtr h, IntPtr l);
  [DllImport("user32", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] i, int size);
  [DllImport("user32")] static extern bool EnumWindows(Enum e, IntPtr l);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr h, Enum e, IntPtr l);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32")] static extern bool SetProcessDPIAware();
  [DllImport("user32")] static extern IntPtr GetKeyboardLayout(uint t);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern IntPtr LoadKeyboardLayout(string id, uint f);
  [DllImport("user32")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  [DllImport("user32")] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, ref TBX l);
  [DllImport("user32")] static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("kernel32")] static extern uint GetCurrentThreadId();
  static void Out(string s) { Console.WriteLine(s); Console.Out.Flush(); }
  static string Cls(IntPtr h) { var s = new StringBuilder(200); GetClassName(h, s, 200); return s.ToString(); }
  static string Txt(IntPtr h) { var s = new StringBuilder(200); GetWindowText(h, s, 200); return s.ToString(); }
  static List<IntPtr> Tops(int pid) {
    var l = new List<IntPtr>();
    EnumWindows((h, _) => { int p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h)) l.Add(h); return true; }, IntPtr.Zero);
    return l;
  }
  static string Describe(IntPtr h) { RECT r; GetWindowRect(h, out r); return h + " [" + Cls(h) + "] 「" + Txt(h) + "」 id=" + GetDlgCtrlID(h) + " " + r; }
  static IntPtr Main_(int pid) { foreach (var h in Tops(pid)) if (Cls(h) != "#32770" && Txt(h) == "tsumugi") return h; return IntPtr.Zero; }
  static void Key(ushort vk, bool up) {
    var i = new INPUT { type = 1 }; i.u.ki = new KI { vk = vk, flags = up ? 2u : 0u };
    if (SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT))) != 1) Out("SendInput failed " + Marshal.GetLastWin32Error());
    Thread.Sleep(20);
  }
  static void Mouse(uint f) { var i = new INPUT { type = 0 }; i.u.mi = new MI { flags = f }; if (SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT))) != 1) Out("mouse failed"); }
  static void Click(int x, int y) { SetCursorPos(x, y); Thread.Sleep(50); Mouse(2); Thread.Sleep(50); Mouse(4); }

  [STAThread] static int Main(string[] a) {
    Console.OutputEncoding = Encoding.UTF8;
    SetProcessDPIAware();
    int pid = a.Length > 1 ? (int.TryParse(a[1], out pid) ? pid : 0) : 0;
    switch (a[0]) {
      case "windows":
        Out("screen " + Screen.PrimaryScreen.Bounds + " work " + Screen.PrimaryScreen.WorkingArea + " front " + Describe(GetForegroundWindow()) + " interactive " + Environment.UserInteractive);
        foreach (var h in Tops(pid)) { Out(Describe(h) + " iconic=" + IsIconic(h) + " zoomed=" + IsZoomed(h)); if (Cls(h) == "#32770") EnumChildWindows(h, (c, _) => { if (IsWindowVisible(c)) Out("    " + Describe(c)); return true; }, IntPtr.Zero); }
        return 0;
      case "title": {
        var t = new TBX { size = Marshal.SizeOf(typeof(TBX)), state = new uint[6], rects = new RECT[6] };
        SendMessage(Main_(pid), 0x033F, IntPtr.Zero, ref t);
        Out("bar " + t.bar + " min " + t.rects[2] + "/" + t.state[2] + " max " + t.rects[3] + "/" + t.state[3] + " close " + t.rects[5] + "/" + t.state[5]);
        return 0;
      }
      case "titleclick": {
        var t = new TBX { size = Marshal.SizeOf(typeof(TBX)), state = new uint[6], rects = new RECT[6] };
        SendMessage(Main_(pid), 0x033F, IntPtr.Zero, ref t);
        var r = t.rects[int.Parse(a[2])]; Click((r.L + r.R) / 2, (r.T + r.B) / 2); return 0;
      }
      case "restore": ShowWindow(Main_(pid), 9); return 0;
      case "maximize": ShowWindow(Main_(pid), 3); return 0;
      case "front": {
        var h = Main_(pid); int p; uint me = GetCurrentThreadId(), other = GetWindowThreadProcessId(GetForegroundWindow(), out p);
        Out("direct " + SetForegroundWindow(h)); 
        if (GetForegroundWindow() != h) { AttachThreadInput(me, other, true); Out("attached " + SetForegroundWindow(h)); AttachThreadInput(me, other, false); }
        Out("front " + Describe(GetForegroundWindow())); return 0;
      }
      case "keys": // keys <vk+vk ...>
        for (int i = 1; i < a.Length; i++) {
          var ks = Array.ConvertAll(a[i].Split('+'), s => Convert.ToUInt16(s, 16));
          foreach (var k in ks) Key(k, false);
          Array.Reverse(ks);
          foreach (var k in ks) Key(k, true);
        }
        return 0;
      case "click": Click(int.Parse(a[1]), int.Parse(a[2])); return 0;
      case "clip":
        if (a[1] == "text") Clipboard.SetText(a[2]);
        if (a[1] == "file") { var c = new System.Collections.Specialized.StringCollection(); c.Add(a[2]); Clipboard.SetFileDropList(c); }
        if (a[1] == "png") Clipboard.SetImage(Image.FromFile(a[2]));
        Out("clip " + string.Join(",", Clipboard.GetDataObject().GetFormats())); return 0;
      case "shot": { var b = Screen.PrimaryScreen.Bounds; using (var m = new Bitmap(b.Width, b.Height)) { using (var g = Graphics.FromImage(m)) g.CopyFromScreen(b.Location, Point.Empty, b.Size); m.Save(a[1]); } return 0; }
      case "layouts":
        foreach (InputLanguage l in InputLanguage.InstalledInputLanguages) Out(l.Culture.Name + " " + l.LayoutName + " " + l.Handle.ToString("X"));
        return 0;
      case "lang": { var h = Main_(pid); var k = LoadKeyboardLayout(a[2], 1); Out("layout " + k.ToString("X") + " post " + PostMessage(h, 0x50, IntPtr.Zero, k)); Thread.Sleep(500); int p; Out("now " + GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), out p)).ToString("X")); return 0; }
      case "focus": case "langall": {
        if (a[0] == "langall") { var k = LoadKeyboardLayout(a[2], 1); foreach (var h in Tops(pid)) { PostMessage(h, 0x50, IntPtr.Zero, k); EnumChildWindows(h, (c, _) => { PostMessage(c, 0x50, IntPtr.Zero, k); return true; }, IntPtr.Zero); } Thread.Sleep(500); }
        var g = new GUI { size = Marshal.SizeOf(typeof(GUI)) };
        GetGUIThreadInfo(0, ref g); int p;
        uint tid = GetWindowThreadProcessId(g.focus, out p);
        Out("focus " + Describe(g.focus) + " pid " + p + " layout " + GetKeyboardLayout(tid).ToString("X")); return 0;
      }
      case "dialog": { // dialog <pid> <path>: ダイアログの欄に入れて決める
        foreach (var h in Tops(pid)) if (Cls(h) == "#32770") {
          IntPtr edit = IntPtr.Zero, ok = IntPtr.Zero;
          EnumChildWindows(h, (c, _) => { if (IsWindowVisible(c)) { if (Cls(c) == "Edit" && (GetDlgCtrlID(c) == 1152 || GetDlgCtrlID(c) == 1148)) edit = c; if (Cls(c) == "Button" && GetDlgCtrlID(c) == 1) ok = c; } return true; }, IntPtr.Zero);
          Out("edit " + edit + " ok " + ok);
          SendMessage(edit, 0x000C, IntPtr.Zero, a[2]); PostMessage(ok, 0x00F5, IntPtr.Zero, IntPtr.Zero); return 0;
        }
        Out("no dialog"); return 1;
      }
      case "drag": { // drag <file> <x> <y>
        int x = int.Parse(a[2]), y = int.Parse(a[3]);
        var f = new Form { FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, Location = new Point(10, 10), Size = new Size(60, 60), TopMost = true, BackColor = Color.Red, ShowInTaskbar = false };
        f.MouseDown += (s, e) => { var d = new DataObject(); var c = new System.Collections.Specialized.StringCollection(); c.Add(a[1]); d.SetFileDropList(c); Out("drag began"); Out("drag ended " + f.DoDragDrop(d, DragDropEffects.Copy | DragDropEffects.Move | DragDropEffects.Link)); f.Close(); };
        f.Shown += (s, e) => new Thread(() => {
          Thread.Sleep(500); SetCursorPos(40, 40); Thread.Sleep(100); Mouse(2); Thread.Sleep(200);
          for (int i = 1; i <= 20; i++) { SetCursorPos(40 + (x - 40) * i / 20, 40 + (y - 40) * i / 20); Mouse(1); Thread.Sleep(40); }
          Thread.Sleep(300); Mouse(4); Thread.Sleep(5000); Out("drag did not end"); Environment.Exit(3);
        }) { IsBackground = true }.Start();
        Application.Run(f); return 0;
      }
    }
    return 1;
  }
}
