-- Add ServiceBusMessageId for JobEvents idempotency (delayed from 006)
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('JobEvents') AND name = 'ServiceBusMessageId')
    ALTER TABLE JobEvents ADD ServiceBusMessageId NVARCHAR(128) NULL;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_JobEvents_ServiceBusMessageId' AND object_id = OBJECT_ID('JobEvents'))
BEGIN
    CREATE UNIQUE INDEX UX_JobEvents_ServiceBusMessageId ON JobEvents (ServiceBusMessageId)
        WHERE ServiceBusMessageId IS NOT NULL;
END
