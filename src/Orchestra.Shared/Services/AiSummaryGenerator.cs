using System.Text;
using System.Text.Json;
using Azure.Core;
using Azure.Identity;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Services;

/// <summary>
/// Generates AI narrative summaries of job runs using Azure AI Foundry.
/// Non-blocking: failures don't crash, job keeps structured summary only.
/// </summary>
public class AiSummaryGenerator
{
    private readonly IHttpClientFactory _httpFactory;
    private readonly IConfiguration _config;
    private readonly ILogger<AiSummaryGenerator> _logger;

    public AiSummaryGenerator(IHttpClientFactory httpFactory, IConfiguration config, ILogger<AiSummaryGenerator> logger)
    {
        _httpFactory = httpFactory;
        _config = config;
        _logger = logger;
    }

    /// <summary>
    /// Generates a narrative summary of a job run using Claude/Foundry.
    /// Returns null on any failure (non-blocking).
    /// Example output: "Agent reviewed chapter for typos and structure. Found 2 issues (fixed inline), confirmed 5.2k words. Code samples verified."
    /// </summary>
    public async Task<string?> GenerateNarrativeAsync(
        Job job,
        string taskTitle,
        List<JobEvent> events,
        CancellationToken ct = default)
    {
        try
        {
            // Extract last assistant message for context
            var lastAssistantMessage = events
                .Where(e => e.EventType == "message_end" && e.Data?.Contains("\"role\":\"assistant\"") == true)
                .LastOrDefault();

            if (lastAssistantMessage == null)
                return null; // No assistant messages, skip narrative

            // Build context for Claude
            var context = new StringBuilder();
            context.AppendLine($"Task: {taskTitle}");
            context.AppendLine($"Job Status: {job.Status}");
            
            if (!string.IsNullOrEmpty(job.WorkBranch))
                context.AppendLine($"Branch: {job.WorkBranch}");
            
            if (job.Status == JobStatus.Completed && job.GitCommitSha != null)
                context.AppendLine($"Changes: Commits pushed");

            // Count events for brief summary
            var turns = events.Count(e => e.EventType == "turn_end");
            var filesWritten = events.Count(e => e.EventType == "tool_execution_end" && e.Data?.Contains("\"write\"") == true);
            var tasksCreated = events.Count(e => e.EventType == "orca_task_create");

            if (turns > 0)
                context.AppendLine($"Agent took {turns} turn(s)");
            if (filesWritten > 0)
                context.AppendLine($"Files modified: {filesWritten}");
            if (tasksCreated > 0)
                context.AppendLine($"Follow-up tasks created: {tasksCreated}");

            // Build prompt for Claude
            var prompt = $"""
            Summarize this agent job in 1-2 concise sentences. What did the agent accomplish? 
            Any key findings, blockers, or recommendations? Be direct and actionable.

            Context:
            {context}

            Agent's final message:
            {ExtractTextFromMessage(lastAssistantMessage.Data)}
            """;

            // Call Foundry
            var narrative = await CallFoundryAsync(prompt, ct);
            return narrative;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to generate AI narrative for job {JobId}", job.Id);
            return null; // Non-blocking failure
        }
    }

    private async Task<string?> CallFoundryAsync(string prompt, CancellationToken ct)
    {
        var resourceId = _config["Foundry:ResourceId"];
        var projectId = _config["Foundry:ProjectId"];

        if (string.IsNullOrEmpty(resourceId) || string.IsNullOrEmpty(projectId))
        {
            _logger.LogWarning("Foundry config missing (ResourceId or ProjectId)");
            return null;
        }

        // Use a fast, cheap model for narrative generation
        var model = "gpt-4o"; // Available deployment on Foundry
        var deploymentUrl = $"https://{resourceId}.openai.azure.com/openai/deployments/{model}/chat/completions?api-version=2024-08-01-preview";

        using var client = _httpFactory.CreateClient();
        
        // Try API key first, fall back to managed identity access token
        var apiKey = _config["Foundry:ApiKey"];
        if (!string.IsNullOrEmpty(apiKey))
        {
            client.DefaultRequestHeaders.Add("api-key", apiKey);
        }
        else
        {
            // Use managed identity to get access token
            var token = await GetAccessTokenAsync(ct);
            if (string.IsNullOrEmpty(token))
            {
                _logger.LogWarning("Failed to obtain access token for Foundry");
                return null;
            }
            client.DefaultRequestHeaders.Add("Authorization", $"Bearer {token}");
        }

        var request = new
        {
            messages = new[]
            {
                new { role = "system", content = "You are a concise technical summarizer. Be brief and actionable." },
                new { role = "user", content = prompt }
            },
            max_tokens = 100,
            temperature = 0.3
        };

        var content = new StringContent(
            JsonSerializer.Serialize(request),
            Encoding.UTF8,
            "application/json");

        var response = await client.PostAsync(deploymentUrl, content, ct);
        if (!response.IsSuccessStatusCode)
        {
            _logger.LogWarning("Foundry call failed: {Status}", (int)response.StatusCode);
            return null;
        }

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        var root = doc.RootElement;
        
        if (root.TryGetProperty("choices", out var choices) && choices.GetArrayLength() > 0)
        {
            var first = choices[0];
            if (first.TryGetProperty("message", out var message) &&
                message.TryGetProperty("content", out var contentProp))
            {
                var narrative = contentProp.GetString()?.Trim();
                return string.IsNullOrWhiteSpace(narrative) ? null : narrative;
            }
        }

        return null;
    }

    private async Task<string?> GetAccessTokenAsync(CancellationToken ct)
    {
        try
        {
            // Use DefaultAzureCredential which respects AZURE_CLIENT_ID environment variable
            var credential = new DefaultAzureCredential();
            var token = await credential.GetTokenAsync(
                new TokenRequestContext(new[] { "https://cognitiveservices.azure.com/.default" }),
                ct);
            return token.Token;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to get access token via managed identity");
            return null;
        }
    }

    private static string ExtractTextFromMessage(string? messageData)
    {
        if (string.IsNullOrEmpty(messageData))
            return "";

        try
        {
            using var doc = JsonDocument.Parse(messageData);
            var root = doc.RootElement;
            
            if (root.TryGetProperty("message", out var message) &&
                message.TryGetProperty("content", out var content))
            {
                var text = content.GetString();
                // Truncate to 500 chars
                return (text?.Length ?? 0) > 500 ? text![..500] : text ?? "";
            }
        }
        catch { }

        return "";
    }
}
