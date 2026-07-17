using System.Collections.Concurrent;
using System.Text;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Orchestra.ServiceDefaults.Logging;

public sealed class RollingFileLoggerProvider : ILoggerProvider, ISupportExternalScope
{
    private readonly OrchestraLoggingOptions _options;
    private IExternalScopeProvider? _scopeProvider;
    private readonly ConcurrentDictionary<string, RollingFileLogger> _loggers = new();
    private readonly object _writeLock = new();
    private bool _disposed;

    public RollingFileLoggerProvider(IOptions<OrchestraLoggingOptions> options)
    {
        _options = options.Value;
    }

    public ILogger CreateLogger(string categoryName) =>
        _loggers.GetOrAdd(categoryName, name => new RollingFileLogger(name, this));

    public void SetScopeProvider(IExternalScopeProvider scopeProvider) => _scopeProvider = scopeProvider;

    internal IExternalScopeProvider? ScopeProvider => _scopeProvider;

    internal void WriteLog(LogLevel level, string category, EventId eventId, string message, Exception? exception)
    {
        if (!_options.Enabled || _disposed) return;
        if (level == LogLevel.None) return;

        var line = FormatLine(level, category, eventId, message, exception);
        lock (_writeLock)
        {
            try
            {
                Directory.CreateDirectory(_options.Directory);
                var path = ActiveLogPath();
                RotateIfNeeded(path);
                File.AppendAllText(path, line + Environment.NewLine, Encoding.UTF8);
            }
            catch
            {
                // Never take down the app because file logging failed.
            }
        }
    }

    private string ActiveLogPath() =>
        Path.Combine(_options.Directory, $"{SanitizeFileStem(_options.ServiceName)}.log");

    private static string FormatLine(LogLevel level, string category, EventId eventId, string message, Exception? exception)
    {
        var ts = DateTimeOffset.UtcNow.ToString("O");
        var sb = new StringBuilder()
            .Append(ts)
            .Append(" [")
            .Append(level.ToString().ToUpperInvariant())
            .Append("] ")
            .Append(category);
        if (eventId.Id != 0 || !string.IsNullOrEmpty(eventId.Name))
            sb.Append(" (").Append(eventId).Append(')');
        sb.Append(": ").Append(message);
        if (exception is not null)
            sb.AppendLine().Append(exception);
        return sb.ToString();
    }

    private void RotateIfNeeded(string activePath)
    {
        if (!File.Exists(activePath)) return;
        var info = new FileInfo(activePath);
        if (info.Length < _options.MaxFileBytes) return;

        var stem = SanitizeFileStem(_options.ServiceName);
        for (var i = _options.MaxRetainedFiles; i >= 1; i--)
        {
            var src = i == 1 ? activePath : RotatedPath(stem, i - 1);
            var dest = RotatedPath(stem, i);
            if (!File.Exists(src)) continue;
            if (File.Exists(dest)) File.Delete(dest);
            File.Move(src, dest);
        }
    }

    private string RotatedPath(string stem, int index) =>
        Path.Combine(_options.Directory, $"{stem}.log.{index}");

    private static string SanitizeFileStem(string value)
    {
        var stem = string.IsNullOrWhiteSpace(value) ? "orchestra" : value.Trim();
        foreach (var ch in Path.GetInvalidFileNameChars())
            stem = stem.Replace(ch, '-');
        return stem;
    }

    public void Dispose()
    {
        _disposed = true;
        _loggers.Clear();
    }
}

internal sealed class RollingFileLogger : ILogger
{
    private readonly string _category;
    private readonly RollingFileLoggerProvider _provider;

    public RollingFileLogger(string category, RollingFileLoggerProvider provider)
    {
        _category = category;
        _provider = provider;
    }

    public IDisposable? BeginScope<TState>(TState state) where TState : notnull =>
        _provider.ScopeProvider?.Push(state);

    public bool IsEnabled(LogLevel logLevel) => logLevel != LogLevel.None;

    public void Log<TState>(
        LogLevel logLevel,
        EventId eventId,
        TState state,
        Exception? exception,
        Func<TState, Exception?, string> formatter)
    {
        if (!IsEnabled(logLevel)) return;
        _provider.WriteLog(logLevel, _category, eventId, formatter(state, exception), exception);
    }
}
