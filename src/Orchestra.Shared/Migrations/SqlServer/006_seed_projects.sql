-- Seed the Unscoped project for tasks without a specific project
INSERT INTO Projects (Id, Name, RepoUrl, Branch, DefaultModel, DefaultMode, CreatedAt)
VALUES ('000000000000', N'Unscoped', N'', N'main', N'gpt-5.4-nano', N'wait-for-human', GETUTCDATE());
