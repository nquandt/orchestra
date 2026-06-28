CREATE TABLE IF NOT EXISTS Projects (
    Id TEXT NOT NULL PRIMARY KEY,
    Name TEXT NOT NULL,
    RepoUrl TEXT NOT NULL,
    Branch TEXT NOT NULL DEFAULT 'main',
    DefaultModel TEXT NOT NULL DEFAULT 'gpt-5.4-nano',
    DefaultMode TEXT NOT NULL DEFAULT 'wait-for-human',
    CreatedAt TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS Jobs (
    Id TEXT NOT NULL PRIMARY KEY,
    ProjectId TEXT NULL,
    TaskId TEXT NULL,
    RepoUrl TEXT NOT NULL,
    Branch TEXT NOT NULL DEFAULT 'main',
    Prompt TEXT NOT NULL,
    Model TEXT NOT NULL DEFAULT 'gpt-5.4-nano',
    Status TEXT NOT NULL DEFAULT 'Queued',
    ContainerId TEXT NULL,
    ContainerHost TEXT NULL,
    ContainerPort INTEGER NOT NULL DEFAULT 8765,
    CredentialName TEXT NULL,
    CreatedBy TEXT NULL,
    CreatedAt TEXT NOT NULL DEFAULT (datetime('now')),
    StartedAt TEXT NULL,
    CompletedAt TEXT NULL,
    ResultSummary TEXT NULL,
    ErrorMessage TEXT NULL,
    WorkBranch TEXT NULL,
    GitCommitSha TEXT NULL,
    PrUrl TEXT NULL,
    PrDescription TEXT NULL,
    IsArchived INTEGER NOT NULL DEFAULT 0,
    PrId INTEGER NULL,
    PrProvider TEXT NULL,
    PrStatus TEXT NULL,
    PrStatusCheckedAt TEXT NULL
);

CREATE TABLE IF NOT EXISTS Tasks (
    Id TEXT NOT NULL PRIMARY KEY,
    ProjectId TEXT NOT NULL,
    ParentId TEXT NULL,
    AssignedJobId TEXT NULL,
    Title TEXT NOT NULL,
    Description TEXT NOT NULL DEFAULT '',
    Status TEXT NOT NULL DEFAULT 'Pending',
    Priority INTEGER NOT NULL DEFAULT 100,
    RoleId TEXT NULL,
    Mode TEXT NOT NULL DEFAULT 'wait-for-human',
    DependencyIds TEXT NULL,
    DependencyRule TEXT NOT NULL DEFAULT 'all',
    ResultSummary TEXT NULL,
    ResultArtifacts TEXT NULL,
    SessionId TEXT NULL,
    GitBranch TEXT NULL,
    CreatedBy TEXT NOT NULL DEFAULT 'system',
    CreatedAt TEXT NOT NULL DEFAULT (datetime('now')),
    StartedAt TEXT NULL,
    CompletedAt TEXT NULL
);

CREATE TABLE IF NOT EXISTS JobEvents (
    Id TEXT NOT NULL PRIMARY KEY,
    JobId TEXT NOT NULL,
    EventType TEXT NOT NULL,
    Data TEXT NOT NULL,
    ServiceBusMessageId TEXT NULL,
    CreatedAt TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS IX_Jobs_Status ON Jobs (Status);
CREATE INDEX IF NOT EXISTS IX_Jobs_CreatedAt ON Jobs (CreatedAt DESC);
CREATE INDEX IF NOT EXISTS IX_JobEvents_JobId_CreatedAt ON JobEvents (JobId, CreatedAt);
CREATE INDEX IF NOT EXISTS IX_Tasks_ProjectId ON Tasks (ProjectId);
CREATE INDEX IF NOT EXISTS IX_Tasks_Status ON Tasks (Status);
CREATE UNIQUE INDEX IF NOT EXISTS UX_JobEvents_ServiceBusMessageId ON JobEvents (ServiceBusMessageId);

INSERT OR IGNORE INTO Projects (Id, Name, RepoUrl, Branch, DefaultModel, DefaultMode, CreatedAt)
VALUES ('000000000000', 'Unscoped', '', 'main', 'gpt-5.4-nano', 'wait-for-human', datetime('now'));
