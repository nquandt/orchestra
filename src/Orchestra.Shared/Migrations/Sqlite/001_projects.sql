CREATE TABLE IF NOT EXISTS Projects (
    Id TEXT NOT NULL PRIMARY KEY,
    Name TEXT NOT NULL,
    RepoUrl TEXT NOT NULL,
    Branch TEXT NOT NULL DEFAULT 'main',
    DefaultModel TEXT NOT NULL DEFAULT 'gpt-5.4-nano',
    DefaultMode TEXT NOT NULL DEFAULT 'wait-for-human',
    CreatedAt TEXT NOT NULL DEFAULT (datetime('now'))
);
