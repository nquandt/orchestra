ALTER TABLE JobEvents ADD COLUMN ServiceBusMessageId TEXT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS UX_JobEvents_ServiceBusMessageId ON JobEvents (ServiceBusMessageId)
    WHERE ServiceBusMessageId IS NOT NULL;
