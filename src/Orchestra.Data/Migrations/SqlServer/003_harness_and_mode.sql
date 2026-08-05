-- Which agent runs, and under what mode.
--
-- Both NULL on every existing row, and NULL means exactly today's behavior: the built-in
-- @orchestra/agent harness with the full tool set. No backfill, and every existing caller stays
-- correct without changing.
--
-- Harness is a free string resolved inside the sandbox against a worker-side registry, for the
-- same reason Model is a free string resolved against Foundry deployments: the API cannot know
-- what a given worker image has installed, and a FK to a table of harness names would be a
-- deployment-ordering problem with no upside. Validation is asymmetric and deliberately so —
-- AgentMode is a closed set the API rejects with 400, Harness is open and the worker fails the
-- job loudly with the unknown id in the message.
IF COL_LENGTH('Jobs', 'Harness') IS NULL
BEGIN
    ALTER TABLE Jobs ADD Harness NVARCHAR(64) NULL;    -- NULL | 'orca' | 'orca-acp'
END

-- The *starting* mode. Mid-session switches are transcript events (harness.mode_changed), not
-- writes here: the column records what was asked for at creation and the event log records what
-- happened, which is the split the codebase already uses everywhere else.
--
-- Migration 002 settles the resolution-timing question and its reasoning transfers verbatim: the
-- resolved answer is recorded on the job, not read live when the sandbox starts, because the
-- Processor provisions some time later and cannot consult the requester, and because a default
-- changed mid-flight must not retroactively change a running session.
IF COL_LENGTH('Jobs', 'AgentMode') IS NULL
BEGIN
    ALTER TABLE Jobs ADD AgentMode NVARCHAR(32) NULL;  -- NULL | 'agent' | 'plan' | 'ask'
END
