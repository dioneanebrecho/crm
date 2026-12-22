// AneRawPrint - utilitario do agente de impressao da Ane Brecho para falar com o spooler do Windows (winspool.drv).
//   AneRawPrint.exe --listar                                     impressoras instaladas, uma por linha
//   AneRawPrint.exe --papel "<impressora>" <largura> <altura>    numero do papel do driver com essa medida (decimos de mm)
//   AneRawPrint.exe --imprimir "<impressora>" "<arquivo>"        envia bytes crus (ZPL)
// Saida (UTF-8): 0 = ok; 2 = impressora nao encontrada; 3 = driver nao aceita RAW; 4 = nao ha papel com essa medida; 1 = outro erro.
// Compilar: mcs -platform:x86 -out:AneRawPrint.exe AneRawPrint.cs   (roda no .NET Framework 4, que ja vem no Windows)
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class AneRawPrint
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public class DOCINFO
    {
        [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool OpenPrinter(string name, out IntPtr h, IntPtr def);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr h);
    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern int StartDocPrinter(IntPtr h, int level, [In] DOCINFO di);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr h);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr h);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr h);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr h, byte[] b, int n, out int w);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PRINTER_INFO_4 { public string pPrinterName; public string pServerName; public uint Attributes; }
    [DllImport("winspool.drv", EntryPoint = "EnumPrintersW", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool EnumPrinters(uint flags, string name, uint level, IntPtr buf, uint cb, out uint needed, out uint returned);

    static string Listar()
    {
        const uint PRINTER_ENUM_LOCAL = 2, PRINTER_ENUM_CONNECTIONS = 4;
        uint flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS, needed, returned;
        EnumPrinters(flags, null, 4, IntPtr.Zero, 0, out needed, out returned);
        if (needed == 0) return "";
        IntPtr buf = Marshal.AllocHGlobal((int)needed);
        try
        {
            if (!EnumPrinters(flags, null, 4, buf, needed, out needed, out returned)) return "";
            var sb = new StringBuilder();
            int size = Marshal.SizeOf(typeof(PRINTER_INFO_4));
            for (int i = 0; i < returned; i++)
            {
                var pi = (PRINTER_INFO_4)Marshal.PtrToStructure(new IntPtr(buf.ToInt64() + i * size), typeof(PRINTER_INFO_4));
                if (sb.Length > 0) sb.Append("\n");
                sb.Append(pi.pPrinterName);
            }
            return sb.ToString();
        }
        finally { Marshal.FreeHGlobal(buf); }
    }

    [DllImport("winspool.drv", EntryPoint = "DeviceCapabilitiesW", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern int DeviceCapabilities(string device, string port, ushort cap, IntPtr output, IntPtr devMode);

    static byte[] Capacidade(string printer, ushort cap, int n, int tamanho)
    {
        IntPtr buf = Marshal.AllocHGlobal(n * tamanho);
        try
        {
            if (DeviceCapabilities(printer, null, cap, buf, IntPtr.Zero) != n) return null;
            var b = new byte[n * tamanho];
            Marshal.Copy(buf, b, 0, b.Length);
            return b;
        }
        finally { Marshal.FreeHGlobal(buf); }
    }

    // O papel precisa ter a largura atravessada no rolo e a altura no sentido do avanco, com ate 1,5 mm de diferenca.
    static int Papel(string printer, int largura, int altura)
    {
        const ushort DC_PAPERS = 2, DC_PAPERSIZE = 3, DC_PAPERNAMES = 16;
        IntPtr h;
        if (!OpenPrinter(printer, out h, IntPtr.Zero))
        {
            Erro("Impressora '" + printer + "' nao encontrada neste PC. Instaladas: " + Listar().Replace("\n", " | "));
            return 2;
        }
        ClosePrinter(h);
        int n = DeviceCapabilities(printer, null, DC_PAPERS, IntPtr.Zero, IntPtr.Zero);
        byte[] ids = null, medidas = null, nomes = null;
        if (n > 0)
        {
            ids = Capacidade(printer, DC_PAPERS, n, 2);
            medidas = Capacidade(printer, DC_PAPERSIZE, n, 8);
            nomes = Capacidade(printer, DC_PAPERNAMES, n, 128);
        }
        if (ids == null || medidas == null) { Erro("O driver nao informou os papeis (erro " + Marshal.GetLastWin32Error() + ")."); return 1; }
        int melhor = -1, menor = int.MaxValue;
        var lista = new StringBuilder();
        for (int i = 0; i < n; i++)
        {
            int l = BitConverter.ToInt32(medidas, i * 8), a = BitConverter.ToInt32(medidas, i * 8 + 4);
            int dl = Math.Abs(l - largura), da = Math.Abs(a - altura);
            if (dl <= 15 && da <= 15 && dl + da < menor) { menor = dl + da; melhor = i; }
            if (i < 12)
            {
                string nome = nomes == null ? "" : Encoding.Unicode.GetString(nomes, i * 128, 128).Split('\0')[0];
                lista.Append(i > 0 ? "; " : "").Append(nome).Append(' ').Append(l / 10.0).Append('x').Append(a / 10.0);
            }
        }
        if (melhor < 0) { Erro("Papeis no driver: " + lista); return 4; }
        Escrever(Console.OpenStandardOutput(), BitConverter.ToUInt16(ids, melhor * 2).ToString());
        return 0;
    }

    static void Escrever(Stream s, string t) { byte[] b = Encoding.UTF8.GetBytes(t + "\n"); s.Write(b, 0, b.Length); s.Flush(); }
    static void Erro(string t) { Escrever(Console.OpenStandardError(), t); }

    static int Imprimir(string printer, string arquivo)
    {
        byte[] data = File.ReadAllBytes(arquivo);
        IntPtr h;
        if (!OpenPrinter(printer, out h, IntPtr.Zero))
        {
            Erro("Impressora '" + printer + "' nao encontrada neste PC (erro " + Marshal.GetLastWin32Error() + "). Instaladas: " + Listar());
            return 2;
        }
        try
        {
            var di = new DOCINFO { pDocName = "Ane etiqueta", pDataType = "RAW" };
            if (StartDocPrinter(h, 1, di) == 0)
            {
                int e = Marshal.GetLastWin32Error();
                if (e == 1804)
                {
                    Erro("O driver da impressora '" + printer + "' nao aceita envio RAW (erro 1804). Use o driver do fabricante ou a conexao Windows (PDF).");
                    return 3;
                }
                Erro("StartDocPrinter falhou (erro " + e + ").");
                return 1;
            }
            try
            {
                if (!StartPagePrinter(h)) { Erro("StartPagePrinter falhou (erro " + Marshal.GetLastWin32Error() + ")."); return 1; }
                int w;
                if (!WritePrinter(h, data, data.Length, out w) || w != data.Length)
                {
                    Erro("WritePrinter falhou (erro " + Marshal.GetLastWin32Error() + ", " + w + "/" + data.Length + " bytes).");
                    return 1;
                }
                EndPagePrinter(h);
            }
            finally { EndDocPrinter(h); }
        }
        finally { ClosePrinter(h); }
        return 0;
    }

    public static int Main(string[] args)
    {
        try
        {
            if (args.Length >= 1 && args[0] == "--listar") { Escrever(Console.OpenStandardOutput(), Listar()); return 0; }
            if (args.Length >= 4 && args[0] == "--papel") return Papel(args[1], int.Parse(args[2]), int.Parse(args[3]));
            if (args.Length >= 3 && args[0] == "--imprimir") return Imprimir(args[1], args[2]);
            Erro("Uso: AneRawPrint.exe --imprimir \"<impressora>\" \"<arquivo>\" | --papel \"<impressora>\" <largura> <altura> | --listar");
            return 1;
        }
        catch (Exception ex)
        {
            Erro(ex.Message);
            return 1;
        }
    }
}
