namespace Orchestra.Domain.Models;

public class JobEvent
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string JobId { get; set; } = string.Empty;
    public string EventType { get; set; } = string.Empty;
    public string Data { get; set; } = string.Empty; // raw JSON from pi RPC
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    /// <summary>Azure Service Bus MessageId — dedupes redelivered worker events.</summary>
    public string? ServiceBusMessageId { get; set; }
}
