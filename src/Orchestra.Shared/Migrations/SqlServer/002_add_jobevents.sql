-- Idempotent: 001_initial.sql already creates JobEvents on fresh installs.
IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'JobEvents')
BEGIN
    CREATE TABLE JobEvents (
        Id NVARCHAR(12) NOT NULL PRIMARY KEY,
        JobId NVARCHAR(12) NOT NULL,
        EventType NVARCHAR(255) NOT NULL,
        Data NVARCHAR(MAX) NOT NULL,
        CreatedAt DATETIME2 NOT NULL DEFAULT GETUTCDATE(),
        ServiceBusMessageId NVARCHAR(128) NULL
    );
END

IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_JobEvents_JobId_CreatedAt' AND object_id = OBJECT_ID('JobEvents'))
    CREATE INDEX IX_JobEvents_JobId_CreatedAt ON JobEvents (JobId, CreatedAt);

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('JobEvents') AND name = 'ServiceBusMessageId')
    ALTER TABLE JobEvents ADD ServiceBusMessageId NVARCHAR(128) NULL;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_JobEvents_ServiceBusMessageId' AND object_id = OBJECT_ID('JobEvents'))
BEGIN
    CREATE UNIQUE INDEX UX_JobEvents_ServiceBusMessageId ON JobEvents (ServiceBusMessageId)
        WHERE ServiceBusMessageId IS NOT NULL;
END
