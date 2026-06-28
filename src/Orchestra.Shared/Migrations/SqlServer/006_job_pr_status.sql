IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('Jobs') AND name = 'PrId')
    ALTER TABLE Jobs ADD PrId INT NULL;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('Jobs') AND name = 'PrProvider')
    ALTER TABLE Jobs ADD PrProvider NVARCHAR(32) NULL;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('Jobs') AND name = 'PrStatus')
    ALTER TABLE Jobs ADD PrStatus NVARCHAR(32) NULL;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('Jobs') AND name = 'PrStatusCheckedAt')
    ALTER TABLE Jobs ADD PrStatusCheckedAt DATETIME2 NULL;

-- ServiceBusMessageId for JobEvents idempotency
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('JobEvents') AND name = 'ServiceBusMessageId')
    ALTER TABLE JobEvents ADD ServiceBusMessageId NVARCHAR(128) NULL;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_JobEvents_ServiceBusMessageId' AND object_id = OBJECT_ID('JobEvents'))
BEGIN
    CREATE UNIQUE INDEX UX_JobEvents_ServiceBusMessageId ON JobEvents (ServiceBusMessageId)
        WHERE ServiceBusMessageId IS NOT NULL;
END
