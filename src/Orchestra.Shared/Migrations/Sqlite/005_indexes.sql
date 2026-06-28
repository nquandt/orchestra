-- Jobs indexes
CREATE INDEX IF NOT EXISTS IX_Jobs_Status ON Jobs (Status);
CREATE INDEX IF NOT EXISTS IX_Jobs_CreatedAt ON Jobs (CreatedAt DESC);

-- JobEvents indexes
CREATE INDEX IF NOT EXISTS IX_JobEvents_JobId_CreatedAt ON JobEvents (JobId, CreatedAt);
CREATE UNIQUE INDEX IF NOT EXISTS UX_JobEvents_ServiceBusMessageId ON JobEvents (ServiceBusMessageId);

-- Tasks indexes
CREATE INDEX IF NOT EXISTS IX_Tasks_ProjectId ON Tasks (ProjectId);
CREATE INDEX IF NOT EXISTS IX_Tasks_Status ON Tasks (Status);
