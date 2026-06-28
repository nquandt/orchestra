-- Idempotent: 001_initial.sql already creates JobEvents on fresh installs.
IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'JobEvents')
BEGIN
    CREATE TABLE JobEvents (
        Id NVARCHAR(12) NOT NULL PRIMARY KEY,
        JobId NVARCHAR(12) NOT NULL,
        EventType NVARCHAR(255) NOT NULL,
        Data NVARCHAR(MAX) NOT NULL,
        CreatedAt DATETIME2 NOT NULL DEFAULT GETUTCDATE()
    );
END

IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_JobEvents_JobId_CreatedAt' AND object_id = OBJECT_ID('JobEvents'))
    CREATE INDEX IX_JobEvents_JobId_CreatedAt ON JobEvents (JobId, CreatedAt);
