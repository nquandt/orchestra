-- Seed the Unscoped project for tasks without a specific project
INSERT OR IGNORE INTO Projects (Id, Name, RepoUrl, Branch, DefaultModel, DefaultMode, CreatedAt)
VALUES ('000000000000', 'Unscoped', '', 'main', 'gpt-5.4-nano', 'wait-for-human', datetime('now'));
