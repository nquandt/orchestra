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
/// Analyzes ALL job events (tool calls, findings, file changes) not just the final message.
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
    /// Generates a narrative summary of a job run using Azure AI Foundry.
    /// Analyzes ALL job events (tool calls, findings, file changes) not just the final message.
    /// Returns null on any failure (non-blocking).
    /// Example output: "Agent reviewed chapter structure (4 turns), found 2 typos and fixed inline, verified 5 code samples compile, confirmed 5.2k word target met."
    /// </summary>
    public async Task<string?> GenerateNarrativeAsync(
        Job job,
        string taskTitle,
        List<JobEvent> events,
        CancellationToken ct = default)
    {
        try
        {
            // Build comprehensive job analysis from events
            var analysis = BuildJobAnalysis(job, taskTitle, events);
            
            if (string.IsNullOrWhiteSpace(analysis))
                return null; // No meaningful events to analyze

            // Call Foundry with full analysis
            var narrative = await CallFoundryAsync(analysis, ct);
            return narrative;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to generate AI narrative for job {JobId}", job.Id);
            return null; // Non-blocking failure
        }
    }

    private string BuildJobAnalysis(Job job, string taskTitle, List<JobEvent> events)
    {
        var analysis = new StringBuilder();
        
        analysis.AppendLine($"Task: {taskTitle}");
        analysis.AppendLine($"Job Status: {job.Status}");
        analysis.AppendLine($"Branch: {job.WorkBranch ?? "(none)"}");
        analysis.AppendLine();
        
        // Count key metrics
        var turns = events.Count(e => e.EventType == "turn_end");
        var filesWritten = events.Count(e => e.EventType == "tool_execution_end" && e.Data?.Contains("\"toolName\":\"write\"") == true);
        var tasksCreated = events.Count(e => e.EventType == "orca_task_create");
        var commitsPushed = events.Count(e => e.EventType == "git.branch-pushed");
        var toolExecutions = events.Where(e => e.EventType == "tool_execution_end").ToList();
        
        analysis.AppendLine($"Execution Summary:");
        analysis.AppendLine($"- {turns} turn{(turns > 1 ? "s" : "")} total");
        if (filesWritten > 0)
            analysis.AppendLine($"- {filesWritten} file{(filesWritten > 1 ? "s" : "")} modified");
        if (tasksCreated > 0)
            analysis.AppendLine($"- {tasksCreated} follow-up task{(tasksCreated > 1 ? "s" : "")} created");
        if (commitsPushed > 0)
            analysis.AppendLine($"- {commitsPushed} commit{(commitsPushed > 1 ? "s" : "")} pushed");
        analysis.AppendLine();
        
        // Extract tool calls and findings
        var readCount = 0;
        var searchCount = 0;
        var modifyCount = 0;
        var errors = new List<string>();
        
        foreach (var evt in toolExecutions)
        {
            if (evt.Data == null) continue;
            try
            {
                if (evt.Data.Contains("\"toolName\":\"read\"")) readCount++;
                else if (evt.Data.Contains("\"toolName\":\"bash\"")) searchCount++;
                else if (evt.Data.Contains("\"toolName\":\"write\"")) modifyCount++;
                
                // Extract error messages
                if (evt.Data.Contains("\"error\":") || evt.Data.Contains("\"failed\":true"))
                {
                    using var doc = JsonDocument.Parse(evt.Data);
                    if (doc.RootElement.TryGetProperty("result", out var result) &&
                        result.TryGetProperty("error", out var errProp))
                    {
                        var errMsg = errProp.GetString();
                        if (!string.IsNullOrEmpty(errMsg) && !errors.Contains(errMsg))
                            errors.Add(errMsg[..Math.Min(100, errMsg.Length)]);
                    }
                }
            }
            catch { }
        }
        
        analysis.AppendLine($"Tools Used:");
        if (readCount > 0) analysis.AppendLine($"- read: {readCount}");
        if (searchCount > 0) analysis.AppendLine($"- bash/search: {searchCount}");
        if (modifyCount > 0) analysis.AppendLine($"- write: {modifyCount}");
        analysis.AppendLine();
        
        // Extract agent log findings
        var logs = events.Where(e => e.EventType == "agent_log").ToList();
        var findingsSummary = ExtractFindingsSummary(logs);
        if (!string.IsNullOrEmpty(findingsSummary))
        {
            analysis.AppendLine($"Agent Findings:");
            analysis.AppendLine(findingsSummary);
            analysis.AppendLine();
        }
        
        // Include errors if any
        if (errors.Count > 0)
        {
            analysis.AppendLine($"Issues Encountered:");
            foreach (var err in errors.Take(3))
                analysis.AppendLine($"- {err}");
            analysis.AppendLine();
        }
        
        // Include final agent message
        var lastMsg = events
            .Where(e => e.EventType == "message_end" && e.Data?.Contains("\"role\":\"assistant\"") == true)
            .LastOrDefault();
        
        if (lastMsg != null)
        {
            var finalText = ExtractTextFromMessage(lastMsg.Data);
            if (!string.IsNullOrEmpty(finalText))
            {
                analysis.AppendLine($"Agent's Final Summary:");
                analysis.AppendLine(finalText[..Math.Min(300, finalText.Length)]);
                if (finalText.Length > 300) analysis.AppendLine("[...]");
            }
        }
        
        return analysis.ToString();
    }
    
    private string ExtractFindingsSummary(List<JobEvent> logs)
    {
        // Try to extract key findings from agent logs
        var findings = new List<string>();
        foreach (var log in logs.Take(5)) // Check first 5 logs for context
        {
            if (log.Data == null) continue;
            try
            {
                using var doc = JsonDocument.Parse(log.Data);
                if (doc.RootElement.TryGetProperty("log", out var logText))
                {
                    var text = logText.GetString();
                    // Look for keywords indicating findings
                    if (!string.IsNullOrEmpty(text) && 
                        (text.Contains("found") || text.Contains("issue") || text.Contains("problem") ||
                         text.Contains("fixed") || text.Contains("verified") || text.Contains("confirmed")))
                    {
                        findings.Add(text[..Math.Min(150, text.Length)]);
                    }
                }
            }
            catch { }
        }
        
        return string.Join("\n", findings);
    }

    private async Task<string?> CallFoundryAsync(string jobAnalysis, CancellationToken ct)
    {
        var resourceId = _config["Foundry:ResourceId"];
        var projectId = _config["Foundry:ProjectId"];

        if (string.IsNullOrEmpty(resourceId) || string.IsNullOrEmpty(projectId))
        {
            _logger.LogWarning("Foundry config missing (ResourceId or ProjectId)");
            return null;
        }

        // Use gpt-4o for comprehensive analysis
        var model = "gpt-4o";
        var deploymentUrl = $"https://{resourceId}.cognitiveservices.azure.com/openai/deployments/{model}/chat/completions?api-version=2024-08-01-preview";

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

        var prompt = $"""
        Summarize this agent job execution in 1-2 concise sentences. What did the agent accomplish?
        Include any key findings, blockers, or notable results. Be direct and actionable.
        
        Job Execution Analysis:
        {jobAnalysis}
        """;

        var request = new
        {
            messages = new[]
            {
                new { role = "system", content = "You are a concise technical summarizer. Summarize job executions objectively." },
                new { role = "user", content = prompt }
            },
            max_tokens = 120,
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
