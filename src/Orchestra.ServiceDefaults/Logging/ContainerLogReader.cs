using System.Text;
using Microsoft.Extensions.Options;

namespace Orchestra.ServiceDefaults.Logging;

public sealed record LogFileInfo(string Name, long Bytes, DateTimeOffset ModifiedAt);

public sealed record LogTailResult(string File, IReadOnlyList<string> Lines, long OffsetBytes);

/// <summary>Reads rolling log files written by <see cref="RollingFileLoggerProvider"/>.</summary>
public sealed class ContainerLogReader
{
    private readonly OrchestraLoggingOptions _options;

    public ContainerLogReader(IOptions<OrchestraLoggingOptions> options) => _options = options.Value;

    public string LogDirectory => _options.Directory;

    public IReadOnlyList<LogFileInfo> ListFiles()
    {
        if (!Directory.Exists(_options.Directory)) return Array.Empty<LogFileInfo>();

        return Directory.EnumerateFiles(_options.Directory, "*.log*")
            .Select(path =>
            {
                var info = new FileInfo(path);
                return new LogFileInfo(info.Name, info.Length, info.LastWriteTimeUtc);
            })
            .OrderByDescending(f => f.ModifiedAt)
            .ToList();
    }

    public LogTailResult Tail(string? fileName, int lines, long offsetBytes = 0)
    {
        var path = ResolveReadablePath(fileName);
        var maxLines = Math.Clamp(lines, 1, 5000);
        var allLines = ReadAllLinesShared(path);
        var slice = allLines.TakeLast(maxLines).ToList();
        var offset = offsetBytes > 0 ? offsetBytes : ComputeOffsetBytes(allLines, slice);
        return new LogTailResult(Path.GetFileName(path), slice, offset);
    }

    public async Task StreamTailAsync(
        string? fileName,
        int initialLines,
        Func<string, Task> onLine,
        CancellationToken cancellationToken)
    {
        var path = ResolveReadablePath(fileName);
        var maxInitial = Math.Clamp(initialLines, 0, 5000);

        long position = 0;
        if (maxInitial > 0)
        {
            var initial = Tail(Path.GetFileName(path), maxInitial);
            foreach (var line in initial.Lines)
                await onLine(line);
            position = initial.OffsetBytes;
        }
        else if (File.Exists(path))
        {
            position = new FileInfo(path).Length;
        }

        while (!cancellationToken.IsCancellationRequested)
        {
            if (!File.Exists(path))
            {
                await Task.Delay(500, cancellationToken);
                continue;
            }

            await using var stream = new FileStream(
                path,
                FileMode.Open,
                FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete);
            stream.Seek(position, SeekOrigin.Begin);
            using var reader = new StreamReader(stream, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);

            while (!cancellationToken.IsCancellationRequested)
            {
                var line = await reader.ReadLineAsync(cancellationToken);
                if (line is null)
                {
                    position = stream.Position;
                    break;
                }
                await onLine(line);
                position = stream.Position;
            }

            await Task.Delay(500, cancellationToken);
        }
    }

    private string ResolveReadablePath(string? fileName)
    {
        var dir = Path.GetFullPath(_options.Directory);
        if (!Directory.Exists(dir))
            throw new DirectoryNotFoundException($"Log directory not found: {dir}");

        string candidate;
        if (string.IsNullOrWhiteSpace(fileName))
        {
            candidate = Path.Combine(dir, $"{SanitizeFileStem(_options.ServiceName)}.log");
        }
        else
        {
            var safeName = Path.GetFileName(fileName.Trim());
            if (string.IsNullOrEmpty(safeName) || safeName != fileName.Trim())
                throw new ArgumentException("Invalid log file name.", nameof(fileName));
            candidate = Path.Combine(dir, safeName);
        }

        var full = Path.GetFullPath(candidate);
        if (!full.StartsWith(dir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
            && !string.Equals(full, dir, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException("Log path escapes configured directory.");

        if (!File.Exists(full))
            throw new FileNotFoundException($"Log file not found: {Path.GetFileName(full)}");

        return full;
    }

    private static List<string> ReadAllLinesShared(string path)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        using var reader = new StreamReader(stream, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
        var lines = new List<string>();
        while (reader.ReadLine() is { } line)
            lines.Add(line);
        return lines;
    }

    private static long ComputeOffsetBytes(IReadOnlyList<string> allLines, IReadOnlyList<string> tailLines)
    {
        if (tailLines.Count == 0) return 0;
        var skip = allLines.Count - tailLines.Count;
        long offset = 0;
        for (var i = 0; i < skip; i++)
            offset += Encoding.UTF8.GetByteCount(allLines[i]) + Environment.NewLine.Length;
        return offset;
    }

    private static string SanitizeFileStem(string value)
    {
        var stem = string.IsNullOrWhiteSpace(value) ? "orchestra" : value.Trim();
        foreach (var ch in Path.GetInvalidFileNameChars())
            stem = stem.Replace(ch, '-');
        return stem;
    }
}
