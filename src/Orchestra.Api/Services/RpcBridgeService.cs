using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Azure.Messaging.ServiceBus;
using Microsoft.EntityFrameworkCore;
using Orchestra.Shared.Data;
using Orchestra.Shared.Models;

namespace Orchestra.Api.Services;

/// <summary>
/// Manages WebSocket connections to worker shims.
/// Each event received from a worker is:
///   1. Persisted to the JobEvents SQL table (durable, replayable)
///   2. Published to the Service Bus "job-events" queue (for Processor to handle lifecycle)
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

        // Service Bus is optional — gracefully degrade if not configured (local dev)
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
            _logger.LogInformation("RpcBridgeService: No Service Bus connection string, events will be SQL-only");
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

        var conn = new JobConnection(jobId, ws, _logger, OnEventReceived);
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

    public async Task DisconnectAsync(string jobId)
    {
        if (_connections.TryRemove(jobId, out var conn))
            await conn.CloseAsync();
    }

    // Called by JobConnection for every event line received from the worker
    private void OnEventReceived(string jobId, string rawJson)
    {
        _ = PersistAndPublishAsync(jobId, rawJson);
    }

    private async Task PersistAndPublishAsync(string jobId, string rawJson)
    {
        // Parse event type
        string eventType = "unknown";
        try
        {
            using var doc = JsonDocument.Parse(rawJson);
            if (doc.RootElement.TryGetProperty("type", out var typeProp))
                eventType = typeProp.GetString() ?? "unknown";
        }
        catch { /* unparseable — store as-is */ }

        // 1. Persist to SQL
        try
        {
            using var scope = _scopeFactory.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<OrchestraDb>();
            db.JobEvents.Add(new JobEvent
            {
                JobId = jobId,
                EventType = eventType,
                Data = rawJson,
            });
            await db.SaveChangesAsync();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to persist event for job {JobId}", jobId);
        }

        // 2. Publish to Service Bus (fire-and-forget, non-critical)
        if (_sbSender != null)
        {
            try
            {
                var payload = JsonSerializer.Serialize(new { jobId, eventType, data = rawJson });
                var msg = new ServiceBusMessage(payload)
                {
                    Subject = eventType,
                    ApplicationProperties = { ["jobId"] = jobId },
                };
                await _sbSender.SendMessageAsync(msg);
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
        JobId = jobId;
        WebSocket = ws;
        _logger = logger;
        _onEvent = onEvent;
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
                        if (!string.IsNullOrEmpty(trimmed))
                            _onEvent(JobId, trimmed);
                    }
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (WebSocketException ex)
        {
            _logger.LogWarning("WebSocket error for job {JobId}: {Error}", JobId, ex.Message);
        }
    }

    public async Task CloseAsync()
    {
        if (WebSocket.State == WebSocketState.Open)
        {
            try { await WebSocket.CloseAsync(WebSocketCloseStatus.NormalClosure, "Closing", CancellationToken.None); }
            catch { }
        }
        WebSocket.Dispose();
    }
}
