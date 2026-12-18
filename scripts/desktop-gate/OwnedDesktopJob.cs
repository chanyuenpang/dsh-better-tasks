using System;
using System.ComponentModel;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;

// Used only by the separately authorized launcher. The process is assigned
// while its primary thread is suspended: no startup child can escape the job.
public sealed class OwnedDesktopJob : IDisposable {
  const uint KillOnJobClose = 0x2000;
  readonly IntPtr job;
  readonly IntPtr process;
  public int Pid { get; private set; }
  bool disposed;
  OwnedDesktopJob(IntPtr j, IntPtr p, int pid) { job=j; process=p; Pid=pid; }
  static Win32Exception Fail() { return new Win32Exception(Marshal.GetLastWin32Error()); }
  static void Check(bool b) { if (!b) throw Fail(); }
  static bool Invalid(IntPtr h) { return h == IntPtr.Zero || h == new IntPtr(-1); }
  public bool RootExited { get { return WaitForSingleObject(process, 0) == 0; } }
  public int[] ActivePids() {
    const int len=8+256*8;
    IntPtr list=Marshal.AllocHGlobal(len);
    try {
      Check(QueryInformationJobObject(job,3,list,len,IntPtr.Zero));
      int n=Marshal.ReadInt32(list,4);
      return Enumerable.Range(0,n).Select(i => checked((int)Marshal.ReadIntPtr(list,8+i*IntPtr.Size).ToInt64())).ToArray();
    } finally { Marshal.FreeHGlobal(list); }
  }
  public void Stop() {
    // The job has no name and does not allow breakaway. A failed query is not
    // permission to switch to name/PID-tree killing outside this job.
    if (ActivePids().Length > 0) Check(TerminateJobObject(job, 1));
  }
  public void Dispose() {
    if (disposed) return;
    disposed=true;
    CloseHandle(job); // KILL_ON_JOB_CLOSE is the fallback, including launcher death.
    CloseHandle(process);
  }
  public static OwnedDesktopJob Start(string exe,string args,string cwd,string log,string[] environment) {
    IntPtr j=CreateJobObject(IntPtr.Zero,null);
    if (Invalid(j)) throw Fail();
    IntPtr output=IntPtr.Zero,input=IntPtr.Zero,env=IntPtr.Zero,ptr=IntPtr.Zero;
    var info=new ProcessInfo();
    bool success=false;
    try {
      var lim=new ExtendedLimits();
      lim.Basic.Flags=KillOnJobClose;
      int size=Marshal.SizeOf(typeof(ExtendedLimits));
      ptr=Marshal.AllocHGlobal(size);
      Marshal.StructureToPtr(lim,ptr,false);
      Check(SetInformationJobObject(j,9,ptr,size));
      var sa=new SecurityAttrs { Size=Marshal.SizeOf(typeof(SecurityAttrs)), Inherit=1 };
      output=CreateFile(log,0x40000000,1,ref sa,1,0x80,IntPtr.Zero); // CREATE_NEW
      if (Invalid(output)) throw Fail();
      input=CreateFile("NUL",0x80000000,3,ref sa,3,0x80,IntPtr.Zero);
      if (Invalid(input)) throw Fail();
      var start=new StartupInfo { Size=Marshal.SizeOf(typeof(StartupInfo)), Flags=0x100, In=input, Out=output, Err=output };
      Array.Sort(environment,StringComparer.OrdinalIgnoreCase);
      env=Marshal.StringToHGlobalUni(string.Join("\0",environment)+"\0\0");
      var line=new StringBuilder("\""+exe+"\" "+args);
      Check(CreateProcess(exe,line,IntPtr.Zero,IntPtr.Zero,true,0x404,env,cwd,ref start,out info)); // SUSPENDED + UNICODE_ENVIRONMENT
      Check(AssignProcessToJobObject(j,info.Process));
      if (ResumeThread(info.Thread)==uint.MaxValue) throw Fail();
      success=true;
      return new OwnedDesktopJob(j,info.Process,info.Pid);
    } finally {
      if (!success) {
        if (!Invalid(info.Process)) { TerminateProcess(info.Process,1); CloseHandle(info.Process); }
        CloseHandle(j);
      }
      if (!Invalid(info.Thread)) CloseHandle(info.Thread);
      if (!Invalid(output)) CloseHandle(output);
      if (!Invalid(input)) CloseHandle(input);
      if (env!=IntPtr.Zero) Marshal.FreeHGlobal(env);
      if (ptr!=IntPtr.Zero) Marshal.FreeHGlobal(ptr);
    }
  }
  [StructLayout(LayoutKind.Sequential)] struct SecurityAttrs { public int Size; public IntPtr SD; public int Inherit; }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr Process, Thread; public int Pid, Tid; }
  [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
    public int Size;
    public IntPtr Reserved, Desktop, Title;
    public int X,Y,XSize,YSize,XCount,YCount,Fill,Flags;
    public short Show,ReservedLen;
    public IntPtr Reserved2,In,Out,Err;
  }
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
    public long ProcessTime,JobTime;
    public uint Flags;
    public UIntPtr MinWS,MaxWS;
    public uint Processes;
    public UIntPtr Affinity;
    public uint Priority,Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
    public BasicLimits Basic;
    public ulong R,W,O,RB,WB,OB;
    public UIntPtr ProcessMem,JobMem,PeakProcess,PeakJob;
  }
  [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a,string n);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr j,int c,IntPtr b,int n);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr j,int c,IntPtr b,int n,IntPtr r);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr j,IntPtr p);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr j,uint e);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr p,uint e);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr h,uint ms);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr t);
  [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateFile(string p,uint ac,uint sh,ref SecurityAttrs sa,uint cd,uint fa,IntPtr t);
  [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool CreateProcess(string exe,StringBuilder args,IntPtr psa,IntPtr tsa,bool inherit,uint flags,IntPtr env,string cwd,ref StartupInfo si,out ProcessInfo pi);
}
