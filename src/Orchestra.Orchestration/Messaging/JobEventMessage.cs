using System.Text.Json;
using System.Text.Json.Serialization;

namespace Orchestra.Orchestration.Messaging;

/// <summary>
/// Strongly typed Service Bus message for job events.
/// Published by the worker (Node.js), consumed by the Processor (.NET).
/// </summary>
public class JobEventMessage
{
    [JsonPropertyName("jobId")]
    public string JobId { get; set; } = string.Empty;

    [JsonPropertyName("eventType")]
    public string EventType { get; set; } = string.Empty;

    /// <summary>Raw JSON string of the event payload (agent harness / worker / platform).</summary>
    [JsonPropertyName("data")]
    public string Data { get; set; } = "{}";

    [JsonExtensionData]
    public Dictionary<string, JsonElement>? Extra { get; set; }

    private static readonly JsonSerializerOptions _opts = new()
    {
        PropertyNameCaseInsensitive = true,
        AllowTrailingCommas = true,
    };

    /// <summary>
    /// Deserialize from a Service Bus message body.
    /// Handles both AMQP String bodies (from Node.js) and binary JSON.
    /// </summary>
    public static JobEventMessage? FromMessageBody(BinaryData body)
    {
        var raw = body.ToString();

        // Node.js ServiceBusClient sends body as an AMQP String, which .NET represents
        // as a JSON-encoded string value: "\"<escaped json>\"". Unwrap if needed.
        if (raw.StartsWith('"'))
        {
            try { raw = JsonSerializer.Deserialize<string>(raw) ?? raw; }
            catch { /* not a JSON string, use as-is */ }
        }

        return JsonSerializer.Deserialize<JobEventMessage>(raw, _opts);
    }
}
