using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Azure.Messaging.ServiceBus;
using Orchestra.Shared.Data;
using Orchestra.Shared.Models;

namespace Orchestra.Api.Services;

/// <summary>
/// Manages WebSocket connections to worker shims.
/// Each event received from a worker is:
///   1. Persisted to the JobEvents SQL table (durable, replayable) via JobEventRepository
///   2. Published to the Service Bus "job-events" queue for Processor lifecycle handling
/// The SSE endpoint polls SQL directly — no in-memory subscriptions needed.
/// </summary>
public class RpcBridgeService : IDisposable
{
    private readonly ILogger<RpcBridgeService> _logger;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ServiceBusSender? _sbSender;
    private readonly ConcurrentDictionary<string, JobConnection> _connections = new();

    public RpcBridgeService(
        ILogger<RpcBridgeService> logger,
        IConfiguration config,
        IServiceScopeFactory scopeFactory)
    {
        _logger = logger;
        _scopeFactory = scopeFactory;

        var sbConn = config.GetConnectionString("messaging");
        if (!string.IsNullOrEmpty(sbConn))
        {
            try
            {
                var sbClient = new ServiceBusClient(sbConn);
                _sbSender = sbClient.CreateSender("job-events");
                _logger.LogInformation("RpcBridgeService: Service Bus connected");
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "RpcBridgeService: Service Bus unavailable, events will be SQL-only");
            }
        }
        else
        {
            _logger.LogInformation("RpcBridgeService: No Service Bus connection — events will be SQL-only");
        }
    }

    public async Task ConnectAsync(string jobId, string host, int port, string? secret = null, CancellationToken ct = default)
    {
        var scheme = port == 443 ? "wss" : "ws";
        var portSuffix = (port == 443 || port == 80) ? "" : $":{port}";
        var url = $"{scheme}://{host}{portSuffix}";
        if (!string.IsNullOrEmpty(secret))
            url += $"?secret={secret}";

        var ws = new ClientWebSocket();
        for (var i = 0; i < 10; i++)
        {
            try { await ws.ConnectAsync(new Uri(url), ct); break; }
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

        var conn = new JobConnection(jobId, ws, _logger, OnEventReceived);
        _connections[jobId] = conn;
        _ = conn.StartReceiveLoopAsync(ct);

        _logger.LogInformation("RPC bridge connected for job {JobId} at {Url}", jobId, url);
    }

    public async Task SendCommandAsync(string jobId, object command, CancellationToken ct = default)
    {
        if (!_connections.TryGetValue(jobId, out var conn))
            throw new InvalidOperationException($"No RPC connection for job {jobId}");

        var json = JsonSerializer.Serialize(command);
        await conn.WebSocket.SendAsync(
            Encoding.UTF8.GetBytes(json), WebSocketMessageType.Text, true, ct);
    }

    public async Task DisconnectAsync(string jobId)
    {
        if (_connections.TryRemove(jobId, out var conn))
            await conn.CloseAsync();
    }

    private void OnEventReceived(string jobId, string rawJson) =>
        _ = PersistAndPublishAsync(jobId, rawJson);

    private async Task PersistAndPublishAsync(string jobId, string rawJson)
    {
        string eventType = "unknown";
        try
        {
            using var doc = JsonDocument.Parse(rawJson);
            if (doc.RootElement.TryGetProperty("type", out var t))
                eventType = t.GetString() ?? "unknown";
        }
        catch { }

        // 1. Persist to SQL via Dapper repository
        try
        {
            using var scope = _scopeFactory.CreateScope();
            var repo = scope.ServiceProvider.GetRequiredService<JobEventRepository>();
            await repo.AppendAsync(new JobEvent
            {
                JobId = jobId,
                EventType = eventType,
                Data = rawJson,
                CreatedAt = DateTime.UtcNow,
            });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to persist event for job {JobId}", jobId);
        }

        // 2. Publish to Service Bus (non-critical)
        if (_sbSender != null)
        {
            try
            {
                var payload = JsonSerializer.Serialize(new { jobId, eventType, data = rawJson });
                await _sbSender.SendMessageAsync(new ServiceBusMessage(payload)
                {
                    Subject = eventType,
                    ApplicationProperties = { ["jobId"] = jobId },
                });
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to publish event to Service Bus for job {JobId}", jobId);
            }
        }
    }

    public void Dispose()
    {
        foreach (var conn in _connections.Values)
            conn.CloseAsync().GetAwaiter().GetResult();
        _connections.Clear();
        _sbSender?.DisposeAsync().AsTask().GetAwaiter().GetResult();
    }
}

internal class JobConnection
{
    public string JobId { get; }
    public ClientWebSocket WebSocket { get; }
    private readonly ILogger _logger;
    private readonly Action<string, string> _onEvent;

    public JobConnection(string jobId, ClientWebSocket ws, ILogger logger, Action<string, string> onEvent)
    {
        JobId = jobId; WebSocket = ws; _logger = logger; _onEvent = onEvent;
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
                if (result.MessageType == WebSocketMessageType.Close) break;

                sb.Append(Encoding.UTF8.GetString(buffer, 0, result.Count));
                if (result.EndOfMessage)
                {
                    foreach (var line in sb.ToString().Split('\n', StringSplitOptions.RemoveEmptyEntries))
                    {
                        var t = line.Trim();
                        if (!string.IsNullOrEmpty(t)) _onEvent(JobId, t);
                    }
                    sb.Clear();
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (WebSocketException ex) { _logger.LogWarning("WebSocket error for {JobId}: {Err}", JobId, ex.Message); }
    }

    public async Task CloseAsync()
    {
        if (WebSocket.State == WebSocketState.Open)
            try { await WebSocket.CloseAsync(WebSocketCloseStatus.NormalClosure, "Closing", CancellationToken.None); } catch { }
        WebSocket.Dispose();
    }
}
