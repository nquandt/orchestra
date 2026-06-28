CREATE TABLE Projects (
    Id NVARCHAR(12) NOT NULL,
    Name NVARCHAR(255) NOT NULL,
    RepoUrl NVARCHAR(1000) NOT NULL,
    Branch NVARCHAR(255) NOT NULL CONSTRAINT DF_Projects_Branch DEFAULT 'main',
    DefaultModel NVARCHAR(255) NOT NULL CONSTRAINT DF_Projects_DefaultModel DEFAULT 'gpt-5.4-nano',
    DefaultMode NVARCHAR(50) NOT NULL CONSTRAINT DF_Projects_DefaultMode DEFAULT 'wait-for-human',
    CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Projects_CreatedAt DEFAULT GETUTCDATE(),
    CONSTRAINT PK_Projects PRIMARY KEY (Id)
);

CREATE TABLE Jobs (
    Id NVARCHAR(12) NOT NULL,
    ProjectId NVARCHAR(12) NULL,
    TaskId NVARCHAR(12) NULL,
    RepoUrl NVARCHAR(1000) NOT NULL,
    Branch NVARCHAR(255) NOT NULL CONSTRAINT DF_Jobs_Branch DEFAULT 'main',
    Prompt NVARCHAR(MAX) NOT NULL,
    Model NVARCHAR(255) NOT NULL CONSTRAINT DF_Jobs_Model DEFAULT 'gpt-5.4-nano',
    Status NVARCHAR(50) NOT NULL CONSTRAINT DF_Jobs_Status DEFAULT 'Queued',
    ContainerId NVARCHAR(255) NULL,
    ContainerHost NVARCHAR(1000) NULL,
    ContainerPort INT NOT NULL CONSTRAINT DF_Jobs_ContainerPort DEFAULT 8765,
    CredentialName NVARCHAR(255) NULL,
    CreatedBy NVARCHAR(255) NULL,
    CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Jobs_CreatedAt DEFAULT GETUTCDATE(),
    StartedAt DATETIME2 NULL,
    CompletedAt DATETIME2 NULL,
    ResultSummary NVARCHAR(MAX) NULL,
    ErrorMessage NVARCHAR(MAX) NULL,
    WorkBranch NVARCHAR(255) NULL,
    GitCommitSha NVARCHAR(64) NULL,
    PrUrl NVARCHAR(2048) NULL,
    PrDescription NVARCHAR(MAX) NULL,
    IsArchived BIT NOT NULL CONSTRAINT DF_Jobs_IsArchived DEFAULT 0,
    PrId INT NULL,
    PrProvider NVARCHAR(32) NULL,
    PrStatus NVARCHAR(32) NULL,
    PrStatusCheckedAt DATETIME2 NULL,
    CONSTRAINT PK_Jobs PRIMARY KEY (Id)
);

CREATE TABLE Tasks (
    Id NVARCHAR(12) NOT NULL,
    ProjectId NVARCHAR(12) NOT NULL,
    ParentId NVARCHAR(12) NULL,
    AssignedJobId NVARCHAR(12) NULL,
    Title NVARCHAR(500) NOT NULL,
    Description NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Tasks_Description DEFAULT '',
    Status NVARCHAR(50) NOT NULL CONSTRAINT DF_Tasks_Status DEFAULT 'Pending',
    Priority INT NOT NULL CONSTRAINT DF_Tasks_Priority DEFAULT 100,
    RoleId NVARCHAR(100) NULL,
    Mode NVARCHAR(50) NOT NULL CONSTRAINT DF_Tasks_Mode DEFAULT 'wait-for-human',
    DependencyIds NVARCHAR(MAX) NULL,
    DependencyRule NVARCHAR(10) NOT NULL CONSTRAINT DF_Tasks_DependencyRule DEFAULT 'all',
    ResultSummary NVARCHAR(MAX) NULL,
    ResultArtifacts NVARCHAR(MAX) NULL,
    SessionId NVARCHAR(255) NULL,
    GitBranch NVARCHAR(255) NULL,
    CreatedBy NVARCHAR(255) NOT NULL CONSTRAINT DF_Tasks_CreatedBy DEFAULT 'system',
    CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Tasks_CreatedAt DEFAULT GETUTCDATE(),
    StartedAt DATETIME2 NULL,
    CompletedAt DATETIME2 NULL,
    CONSTRAINT PK_Tasks PRIMARY KEY (Id),
    CONSTRAINT FK_Tasks_Projects_ProjectId FOREIGN KEY (ProjectId) REFERENCES Projects(Id)
);

CREATE TABLE JobEvents (
    Id NVARCHAR(12) NOT NULL,
    JobId NVARCHAR(12) NOT NULL,
    EventType NVARCHAR(255) NOT NULL,
    Data NVARCHAR(MAX) NOT NULL,
    ServiceBusMessageId NVARCHAR(128) NULL,
    CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_JobEvents_CreatedAt DEFAULT GETUTCDATE(),
    CONSTRAINT PK_JobEvents PRIMARY KEY (Id)
);

CREATE INDEX IX_Jobs_Status ON Jobs (Status);
CREATE INDEX IX_Jobs_CreatedAt ON Jobs (CreatedAt DESC);
CREATE INDEX IX_JobEvents_JobId_CreatedAt ON JobEvents (JobId, CreatedAt);
CREATE INDEX IX_Tasks_ProjectId ON Tasks (ProjectId);
CREATE INDEX IX_Tasks_Status ON Tasks (Status);
CREATE UNIQUE INDEX UX_JobEvents_ServiceBusMessageId ON JobEvents (ServiceBusMessageId)
    WHERE ServiceBusMessageId IS NOT NULL;

INSERT INTO Projects (Id, Name, RepoUrl, Branch, DefaultModel, DefaultMode, CreatedAt)
VALUES ('000000000000', N'Unscoped', N'', N'main', N'gpt-5.4-nano', N'wait-for-human', GETUTCDATE());
