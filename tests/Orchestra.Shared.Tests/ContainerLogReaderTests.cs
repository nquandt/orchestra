using Microsoft.Extensions.Options;
using Orchestra.ServiceDefaults.Logging;
using Xunit;

namespace Orchestra.Shared.Tests;

public class ContainerLogReaderTests : IDisposable
{
    private readonly string _dir;

    public ContainerLogReaderTests()
    {
        _dir = Path.Combine(Path.GetTempPath(), "orchestra-log-tests-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(_dir);
    }

    public void Dispose()
    {
        if (Directory.Exists(_dir))
            Directory.Delete(_dir, recursive: true);
    }

    [Fact]
    public void Tail_ReturnsLastLines()
    {
        var path = Path.Combine(_dir, "orchestra-api.log");
        File.WriteAllLines(path, ["line-1", "line-2", "line-3"]);

        var reader = CreateReader("orchestra-api");
        var tail = reader.Tail("orchestra-api.log", lines: 2);

        Assert.Equal(["line-2", "line-3"], tail.Lines);
    }

    [Fact]
    public void ListFiles_IncludesRotatedFiles()
    {
        File.WriteAllText(Path.Combine(_dir, "orchestra-api.log"), "active");
        File.WriteAllText(Path.Combine(_dir, "orchestra-processor.log.1"), "rotated");

        var reader = CreateReader("orchestra-api");
        var files = reader.ListFiles();

        Assert.Equal(2, files.Count);
        Assert.Contains(files, f => f.Name == "orchestra-api.log");
        Assert.Contains(files, f => f.Name == "orchestra-processor.log.1");
    }

    [Fact]
    public void Tail_RejectsPathTraversal()
    {
        var reader = CreateReader("orchestra-api");
        Assert.Throws<ArgumentException>(() => reader.Tail("../secrets.txt", lines: 10));
    }

    private ContainerLogReader CreateReader(string serviceName)
    {
        var options = Options.Create(new OrchestraLoggingOptions
        {
            Directory = _dir,
            ServiceName = serviceName,
        });
        return new ContainerLogReader(options);
    }
}
