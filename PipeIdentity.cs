using Microsoft.Win32.SafeHandles;
using System.IO.Pipes;
using System.Runtime.InteropServices;

// PRoot rewrites geteuid() and credentials of peers in the same trace to zero.
// Across traces SO_PEERCRED instead reports the Android app's kernel UID.
static class PipeIdentity
{
    static readonly uint? HostUid = DetectMappedRoot();
    public static PipeOptions Options => PipeOptions.Asynchronous |
        (HostUid.HasValue ? PipeOptions.None : PipeOptions.CurrentUserOnly);

    static uint? DetectMappedRoot()
    {
        if (!OperatingSystem.IsLinux() || geteuid() != 0) return null;
        var uid = TryKernelUid("self");
        return uid == 0 ? null : uid;
    }

    internal static uint? TryKernelUid(string pid)
    {
        try
        {
            var fields = File.ReadLines($"/proc/{pid}/status")
                .FirstOrDefault(l => l.StartsWith("Uid:", StringComparison.Ordinal))?
                .Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            return fields is { Length: >= 3 } && uint.TryParse(fields[2], out var uid) ? uid : null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }
    }

    public static bool Allows(PipeStream pipe)
    {
        return HostUid is not uint own || AllowsLinuxPeer(pipe, own);
    }

    internal static bool AllowsLinuxPeer(PipeStream pipe, uint own)
    {
        const int SolSocket = 1, SoPeerCred = 17;
        uint length = (uint)Marshal.SizeOf<Credentials>();
        if (getsockopt(pipe.SafePipeHandle, SolSocket, SoPeerCred, out var peer, ref length) != 0 ||
            length != Marshal.SizeOf<Credentials>() || peer.Pid <= 0) return false;
        return Matches(own, peer.Uid, () => TryKernelUid(peer.Pid.ToString()));
    }

    internal static bool Matches(uint own, uint reported, Func<uint?> lookup)
    {
        if (reported == own) return true;
        if (reported != 0) return false;
        // Never accept a virtual root identity without verifying the actual peer.
        return lookup() == own;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Credentials { public int Pid; public uint Uid; public uint Gid; }

    [DllImport("libc")]
    static extern uint geteuid();

    [DllImport("libc")]
    static extern int getsockopt(SafePipeHandle socket, int level, int option, out Credentials data, ref uint length);
}
