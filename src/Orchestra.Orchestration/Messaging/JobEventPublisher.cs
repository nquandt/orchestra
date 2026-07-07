using System.Text.Json;
using Azure.Messaging.ServiceBus;

namespace Orchestra.Orchestration.Messaging;

/// <summary>
/// Publishes internal events to the job-events Service Bus queue.
/// Used by the API (lazy PR refresh) and Processor (follow-up checks).
/// </summary>
public class JobEventPublisher
{
    private readonly ServiceBusClient? _client;

    public JobEventPublisher(ServiceBusClient? client) => _client = client;

    public bool IsConfigured => _client is not null;

    public async Task PublishAsync(
        string jobId,
        string eventType,
        object? data = null,
        CancellationToken ct = default)
    {
        if (_client is null) return;

        var payload = new JobEventMessage
        {
            JobId = jobId,
            EventType = eventType,
            Data = JsonSerializer.Serialize(data ?? new { }),
        };

        await using var sender = _client.CreateSender("job-events");
        var json = JsonSerializer.Serialize(payload);
        await sender.SendMessageAsync(new ServiceBusMessage(json)
        {
            ApplicationProperties =
            {
                ["jobId"] = jobId,
                ["eventType"] = eventType,
            },
        }, ct);
    }
}
