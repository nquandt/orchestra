namespace Orchestra.ServiceDefaults.Logging;

/// <summary>
/// Rolling file logging for container ephemeral storage (~1GB). Default budget: 500MB
/// (10 × 50MB files). Console logging remains enabled for platform log streams.
/// </summary>
public sealed class OrchestraLoggingOptions
{
    public const string SectionName = "Orchestra:Logging";

    /// <summary>Directory for rolling log files. Created lazily on first write.</summary>
    public string Directory { get; set; } = "./logs";

    /// <summary>Base name for log files (writes {ServiceName}.log plus rotated suffixes).</summary>
    public string ServiceName { get; set; } = "orchestra";

    public bool Enabled { get; set; } = true;

    /// <summary>Rotate when the active file exceeds this size.</summary>
    public long MaxFileBytes { get; set; } = 50L * 1024 * 1024;

    /// <summary>Number of rotated files to retain (active file is additional).</summary>
    public int MaxRetainedFiles { get; set; } = 10;
}
