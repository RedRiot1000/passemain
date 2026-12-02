// PasseMain - module d'envoi clavier / souris.
// Lit des commandes sur l'entree standard, une par ligne :
//   m dx dy        deplacement relatif de la souris
//   b n d          bouton n (0 gauche, 1 milieu, 2 droit, 3 lateral 1, 4 lateral 2), d = 1 appui / 0 relache
//   w delta        molette (120 = un cran vers le haut)
//   k scan ext d   touche par scancode, ext = 1 si touche etendue, d = 1 appui / 0 relache
// Avec l'argument --dry, rien n'est envoye : les commandes sont juste recopiees en sortie (tests).
using System;
using System.Globalization;
using System.Runtime.InteropServices;

static class InputHelper
{
    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public InputUnion u; }

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    const uint MOVE = 0x0001, LDOWN = 0x0002, LUP = 0x0004, RDOWN = 0x0008, RUP = 0x0010,
               MDOWN = 0x0020, MUP = 0x0040, XDOWN = 0x0080, XUP = 0x0100, WHEEL = 0x0800;
    const uint KEYUP = 0x0002, SCANCODE = 0x0008, EXTENDED = 0x0001;

    static bool dry;
    static bool warned;

    static void Send(INPUT input)
    {
        uint n = SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
        if (n == 0 && !warned)
        {
            warned = true;
            Console.Out.WriteLine("ERR blocked");
            Console.Out.Flush();
        }
    }

    static void Mouse(int dx, int dy, uint data, uint flags)
    {
        INPUT i = new INPUT();
        i.type = 0;
        i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.mouseData = data; i.u.mi.dwFlags = flags;
        Send(i);
    }

    static void Key(ushort scan, bool ext, bool down)
    {
        INPUT i = new INPUT();
        i.type = 1;
        i.u.ki.wScan = scan;
        i.u.ki.dwFlags = SCANCODE | (ext ? EXTENDED : 0) | (down ? 0 : KEYUP);
        Send(i);
    }

    static int Int(string s) { return int.Parse(s, CultureInfo.InvariantCulture); }

    static int Main(string[] args)
    {
        dry = args.Length > 0 && args[0] == "--dry";
        Console.Out.WriteLine("ok");
        Console.Out.Flush();
        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            if (line.Length == 0) continue;
            if (dry) { Console.Out.WriteLine("DRY " + line); Console.Out.Flush(); continue; }
            try
            {
                string[] p = line.Split(' ');
                switch (p[0])
                {
                    case "m": Mouse(Int(p[1]), Int(p[2]), 0, MOVE); break;
                    case "w": Mouse(0, 0, unchecked((uint)Int(p[1])), WHEEL); break;
                    case "b":
                    {
                        int n = Int(p[1]); bool d = p[2] == "1";
                        if (n == 0) Mouse(0, 0, 0, d ? LDOWN : LUP);
                        else if (n == 1) Mouse(0, 0, 0, d ? MDOWN : MUP);
                        else if (n == 2) Mouse(0, 0, 0, d ? RDOWN : RUP);
                        else if (n == 3) Mouse(0, 0, 1, d ? XDOWN : XUP);
                        else if (n == 4) Mouse(0, 0, 2, d ? XDOWN : XUP);
                        break;
                    }
                    case "k": Key((ushort)Int(p[1]), p[2] == "1", p[3] == "1"); break;
                    case "q": return 0;
                }
            }
            catch (Exception) { /* ligne mal formee : ignoree */ }
        }
        return 0;
    }
}
