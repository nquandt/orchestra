-- Cost tracking: cumulative token usage per job, updated as assistant turns
-- complete. CostUsd is computed by the app from tokens + Model at accumulate
-- time (spec: cost tracking for jobs/sessions, rolled up to tasks/projects).
IF COL_LENGTH('Jobs', 'InputTokens') IS NULL
BEGIN
    ALTER TABLE Jobs ADD InputTokens BIGINT NOT NULL CONSTRAINT DF_Jobs_InputTokens DEFAULT 0;
END
IF COL_LENGTH('Jobs', 'OutputTokens') IS NULL
BEGIN
    ALTER TABLE Jobs ADD OutputTokens BIGINT NOT NULL CONSTRAINT DF_Jobs_OutputTokens DEFAULT 0;
END
IF COL_LENGTH('Jobs', 'CacheReadTokens') IS NULL
BEGIN
    ALTER TABLE Jobs ADD CacheReadTokens BIGINT NOT NULL CONSTRAINT DF_Jobs_CacheReadTokens DEFAULT 0;
END
IF COL_LENGTH('Jobs', 'CacheWriteTokens') IS NULL
BEGIN
    ALTER TABLE Jobs ADD CacheWriteTokens BIGINT NOT NULL CONSTRAINT DF_Jobs_CacheWriteTokens DEFAULT 0;
END
IF COL_LENGTH('Jobs', 'CostUsd') IS NULL
BEGIN
    ALTER TABLE Jobs ADD CostUsd DECIMAL(10, 4) NOT NULL CONSTRAINT DF_Jobs_CostUsd DEFAULT 0;
END
