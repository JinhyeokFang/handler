using System;
using System.Collections;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class Launcher
{
    const int StandardInput = -10, StandardOutput = -11, StandardError = -12;
    const uint UseStandardHandles = 0x100, UnicodeEnvironment = 0x400, Suspended = 0x4, Forever = 0xffffffff, KillOnClose = 0x2000, BreakawayAllowed = 0x1000;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo
    {
        public int Size; public string Reserved, Desktop, Title; public int X, Y, Width, Height, CharsWide, CharsHigh, Fill; public uint Flags; public short Show, ReservedBytes; public IntPtr ReservedData, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInformation { public IntPtr Process, Thread; public int ProcessId, ThreadId; }

    [StructLayout(LayoutKind.Sequential)]
    struct JobLimits
    {
        public long ProcessTime, JobTime; public uint Flags; public UIntPtr MinimumSet, MaximumSet; public uint Active; public UIntPtr Affinity; public uint Priority, Scheduling;
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes; public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
    }

    delegate bool ConsoleHandler(uint signal);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetCommandLineW();
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(ConsoleHandler handler, bool add);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessW(string file, StringBuilder line, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string folder, ref StartupInfo startup, out ProcessInformation made);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint wait);
    [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll")] static extern IntPtr CreateJobObjectW(IntPtr security, IntPtr name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    static string GivenArguments()
    {
        string line = Marshal.PtrToStringUni(GetCommandLineW());
        bool quoted = false;
        int at = 0;
        for (; at < line.Length && (quoted || !char.IsWhiteSpace(line[at])); at++) if (line[at] == '"') quoted = !quoted;
        return line.Substring(at);
    }

    static IntPtr EnvironmentBlock(string[] settings)
    {
        IDictionary all = Environment.GetEnvironmentVariables();
        foreach (string setting in settings)
        {
            int cut = setting.IndexOf('=');
            if (cut <= 0) continue;
            if (cut == setting.Length - 1) all.Remove(setting.Substring(0, cut));
            else all[setting.Substring(0, cut)] = setting.Substring(cut + 1);
        }
        string[] entries = new string[all.Count];
        int index = 0;
        foreach (DictionaryEntry entry in all) entries[index++] = entry.Key + "=" + entry.Value;
        Array.Sort(entries, StringComparer.OrdinalIgnoreCase);
        return Marshal.StringToHGlobalUni(string.Join("\0", entries) + "\0\0");
    }

    static IntPtr Passed(int which)
    {
        IntPtr handle = GetStdHandle(which);
        SetHandleInformation(handle, 1, 1);
        return handle;
    }

    static int Main()
    {
        string self = System.Reflection.Assembly.GetExecutingAssembly().Location;
        string folder = Path.GetDirectoryName(self);
        string[] plan;
        try { plan = File.ReadAllLines(Path.ChangeExtension(self, ".launch"), Encoding.UTF8); }
        catch (Exception error) { Console.Error.WriteLine(error.Message); return 127; }
        string program = Path.GetFullPath(Path.Combine(folder, Environment.ExpandEnvironmentVariables(plan[0])));
        string script = plan.Length > 1 && plan[1] != "" ? " \"" + Path.GetFullPath(Path.Combine(folder, plan[1])) + "\"" : "";
        string before = plan.Length > 2 && plan[2] != "" ? " " + plan[2] : "";
        string[] settings = plan.Length > 3 ? new ArraySegment<string>(plan, 3, plan.Length - 3).ToArrayOf() : new string[0];
        SetConsoleCtrlHandler(signal => signal <= 1, true);
        StartupInfo startup = new StartupInfo();
        startup.Size = Marshal.SizeOf(typeof(StartupInfo));
        startup.Flags = UseStandardHandles;
        startup.Input = Passed(StandardInput);
        startup.Output = Passed(StandardOutput);
        startup.Error = Passed(StandardError);
        ProcessInformation made;
        StringBuilder line = new StringBuilder("\"" + program + "\"" + script + before + GivenArguments());
        if (!CreateProcessW(program, line, IntPtr.Zero, IntPtr.Zero, true, UnicodeEnvironment | Suspended, EnvironmentBlock(settings), null, ref startup, out made))
        {
            Console.Error.WriteLine(program + ": Windows error " + Marshal.GetLastWin32Error());
            return 127;
        }
        IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        JobLimits limits = new JobLimits();
        limits.Flags = KillOnClose | BreakawayAllowed;
        SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(JobLimits)));
        AssignProcessToJobObject(job, made.Process);
        ResumeThread(made.Thread);
        WaitForSingleObject(made.Process, Forever);
        uint code;
        GetExitCodeProcess(made.Process, out code);
        return unchecked((int)code);
    }

    static string[] ToArrayOf(this ArraySegment<string> part)
    {
        string[] copy = new string[part.Count];
        Array.Copy(part.Array, part.Offset, copy, 0, part.Count);
        return copy;
    }
}
