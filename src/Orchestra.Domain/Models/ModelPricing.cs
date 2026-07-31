namespace Orchestra.Domain.Models;

/// <summary>$ per 1M tokens, by rate kind. Cache-read/write default to the input rate when unset.</summary>
public record ModelRate(decimal InputPer1M, decimal OutputPer1M, decimal? CacheReadPer1M = null, decimal? CacheWritePer1M = null)
{
    public decimal EffectiveCacheReadPer1M => CacheReadPer1M ?? InputPer1M;
    public decimal EffectiveCacheWritePer1M => CacheWritePer1M ?? InputPer1M;
}

/// <summary>
/// Static $/1M-token pricing, keyed by the model ids in foundry.ts's MODEL_DEFAULTS.
/// Update here when providers change list prices — no other code needs to change.
/// </summary>
public static class ModelPricing
{
    private static readonly Dictionary<string, ModelRate> Rates = new(StringComparer.OrdinalIgnoreCase)
    {
        ["claude-sonnet-4-5"] = new ModelRate(3.00m, 15.00m, 0.30m, 3.75m),
        ["claude-sonnet-4-6"] = new ModelRate(3.00m, 15.00m, 0.30m, 3.75m),
        ["claude-haiku-4-5"] = new ModelRate(1.00m, 5.00m, 0.10m, 1.25m),
        ["claude-opus-4-5"] = new ModelRate(15.00m, 75.00m, 1.50m, 18.75m),
        ["gpt-5.4-nano"] = new ModelRate(0.05m, 0.40m),
        ["gpt-4o"] = new ModelRate(2.50m, 10.00m, 1.25m),
        ["gpt-4o-mini"] = new ModelRate(0.15m, 0.60m, 0.075m),
        ["Kimi-K2.5"] = new ModelRate(0.60m, 2.50m),
        ["Kimi-K2.6"] = new ModelRate(0.60m, 2.50m),
    };

    /// <summary>Unknown models cost $0 — a job with no priced model shows 0 rather than throwing.</summary>
    public static decimal ComputeCostUsd(string? model, long inputTokens, long outputTokens, long cacheReadTokens, long cacheWriteTokens)
    {
        if (model is null || !Rates.TryGetValue(model, out var rate)) return 0m;
        return
            inputTokens / 1_000_000m * rate.InputPer1M +
            outputTokens / 1_000_000m * rate.OutputPer1M +
            cacheReadTokens / 1_000_000m * rate.EffectiveCacheReadPer1M +
            cacheWriteTokens / 1_000_000m * rate.EffectiveCacheWritePer1M;
    }
}
