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
