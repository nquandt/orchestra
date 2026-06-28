INSERT OR IGNORE INTO Projects (Id, Name, RepoUrl, Branch, DefaultModel, DefaultMode, CreatedAt)
VALUES ('000000000000', 'Unscoped', '', 'main', 'gpt-5.4-nano', 'wait-for-human', datetime('now'));

UPDATE Tasks
SET ProjectId = '000000000000'
WHERE ProjectId IS NULL OR trim(ProjectId) = '';
