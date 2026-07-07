-- Jobs indexes
CREATE INDEX IX_Jobs_Status ON Jobs (Status);
CREATE INDEX IX_Jobs_CreatedAt ON Jobs (CreatedAt DESC);

-- JobEvents indexes
CREATE INDEX IX_JobEvents_JobId_CreatedAt ON JobEvents (JobId, CreatedAt);
CREATE UNIQUE INDEX UX_JobEvents_ServiceBusMessageId ON JobEvents (ServiceBusMessageId)
    WHERE ServiceBusMessageId IS NOT NULL;

-- Tasks indexes
CREATE INDEX IX_Tasks_ProjectId ON Tasks (ProjectId);
CREATE INDEX IX_Tasks_Status ON Tasks (Status);
