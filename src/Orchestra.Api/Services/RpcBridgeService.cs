using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace Orchestra.Api.Services;

/// <summary>
/// Manages WebSocket connections to worker shims and provides
/// event streaming + command relay per job.
/// </summary>
public class RpcBridgeService : IDisposable
{
    private readonly ILogger<RpcBridgeService> _logger;
    private readonly ConcurrentDictionary<string, JobConnection> _connections = new();

    public RpcBridgeService(ILogger<RpcBridgeService> logger)
    {
        _logger = logger;
    }

    public async Task ConnectAsync(string jobId, string host, int port, string? secret = null, CancellationToken ct = default)
    {
        var url = $"ws://{host}:{port}";
        if (!string.IsNullOrEmpty(secret))
            url += $"?secret={secret}";

        var ws = new ClientWebSocket();

        // Retry connection (worker may still be starting)
        for (var i = 0; i < 10; i++)
        {
            try
            {
                await ws.ConnectAsync(new Uri(url), ct);
                break;
            }
            catch (Exception ex) when (i < 9)
            {
                _logger.LogDebug("Connection attempt {Attempt} to {Url} failed: {Error}", i + 1, url, ex.Message);
                await Task.Delay(1000 * (i + 1), ct);
                ws.Dispose();
                ws = new ClientWebSocket();
            }
        }

        if (ws.State != WebSocketState.Open)
            throw new InvalidOperationException($"Failed to connect to worker at {url}");

        var conn = new JobConnection(jobId, ws, _logger);
        _connections[jobId] = conn;

        _ = conn.StartReceiveLoopAsync(ct);

        _logger.LogInformation("RPC bridge connected for job {JobId} at {Url}", jobId, url);
    }

    public async Task SendCommandAsync(string jobId, object command, CancellationToken ct = default)
    {
        if (!_connections.TryGetValue(jobId, out var conn))
            throw new InvalidOperationException($"No connection for job {jobId}");

        var json = JsonSerializer.Serialize(command);
        var bytes = Encoding.UTF8.GetBytes(json);
        await conn.WebSocket.SendAsync(bytes, WebSocketMessageType.Text, true, ct);
    }

    /// <summary>
    /// Subscribe to events for a job. Multiple subscribers are supported.
    /// Returns a channel reader that receives all events from the point of subscription.
    /// </summary>
    public IAsyncEnumerable<string> SubscribeAsync(string jobId, CancellationToken ct = default)
    {
        if (!_connections.TryGetValue(jobId, out var conn))
            throw new InvalidOperationException($"No connection for job {jobId}");

        return conn.Subscribe(ct);
    }

    public async Task DisconnectAsync(string jobId)
    {
        if (_connections.TryRemove(jobId, out var conn))
        {
            await conn.CloseAsync();
        }
    }

    public void Dispose()
    {
        foreach (var conn in _connections.Values)
        {
            conn.CloseAsync().GetAwaiter().GetResult();
        }
        _connections.Clear();
    }
}

internal class JobConnection
{
    public string JobId { get; }
    public ClientWebSocket WebSocket { get; }

    private readonly ILogger _logger;
    private readonly ConcurrentDictionary<int, System.Threading.Channels.Channel<string>> _subscribers = new();
    private int _nextSubId = 0;

    // Buffer past events so late subscribers (SSE) can catch up
    private readonly ConcurrentQueue<string> _eventHistory = new();
    private bool _completed;

    public JobConnection(string jobId, ClientWebSocket ws, ILogger logger)
    {
        JobId = jobId;
        WebSocket = ws;
        _logger = logger;
    }

    public async IAsyncEnumerable<string> Subscribe([System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken ct)
    {
        var channel = System.Threading.Channels.Channel.CreateUnbounded<string>();
        var subId = Interlocked.Increment(ref _nextSubId);
        _subscribers[subId] = channel;

        try
        {
            // Replay history
            foreach (var past in _eventHistory)
            {
                yield return past;
            }

            // Stream new events
            await foreach (var evt in channel.Reader.ReadAllAsync(ct))
            {
                yield return evt;
            }
        }
        finally
        {
            _subscribers.TryRemove(subId, out _);
        }
    }

    public async Task StartReceiveLoopAsync(CancellationToken ct)
    {
        var buffer = new byte[64 * 1024];
        var sb = new StringBuilder();

        try
        {
            while (WebSocket.State == WebSocketState.Open && !ct.IsCancellationRequested)
            {
                var result = await WebSocket.ReceiveAsync(buffer, ct);

                if (result.MessageType == WebSocketMessageType.Close)
                {
                    _logger.LogInformation("Worker closed connection for job {JobId}", JobId);
                    break;
                }

                sb.Append(Encoding.UTF8.GetString(buffer, 0, result.Count));

                if (result.EndOfMessage)
                {
                    var message = sb.ToString();
                    sb.Clear();

                    foreach (var line in message.Split('\n', StringSplitOptions.RemoveEmptyEntries))
                    {
                        var trimmed = line.Trim();
                        if (string.IsNullOrEmpty(trimmed)) continue;

                        _eventHistory.Enqueue(trimmed);
                        foreach (var sub in _subscribers.Values)
                        {
                            await sub.Writer.WriteAsync(trimmed, ct);
                        }
                    }
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (WebSocketException ex)
        {
            _logger.LogWarning("WebSocket error for job {JobId}: {Error}", JobId, ex.Message);
        }
        finally
        {
            _completed = true;
            foreach (var sub in _subscribers.Values)
            {
                sub.Writer.Complete();
            }
        }
    }

    public async Task CloseAsync()
    {
        if (WebSocket.State == WebSocketState.Open)
        {
            try
            {
                await WebSocket.CloseAsync(WebSocketCloseStatus.NormalClosure, "Closing", CancellationToken.None);
            }
            catch { }
        }
        WebSocket.Dispose();
    }
}
