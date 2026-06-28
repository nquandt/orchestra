CREATE TABLE IF NOT EXISTS JobEvents (
    Id TEXT NOT NULL PRIMARY KEY,
    JobId TEXT NOT NULL,
    EventType TEXT NOT NULL,
    Data TEXT NOT NULL,
    ServiceBusMessageId TEXT NULL,
    CreatedAt TEXT NOT NULL DEFAULT (datetime('now'))
);
