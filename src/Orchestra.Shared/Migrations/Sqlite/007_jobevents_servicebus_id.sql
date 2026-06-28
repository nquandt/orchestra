-- Add ServiceBusMessageId for JobEvents idempotency (delayed from 005)
ALTER TABLE JobEvents ADD COLUMN ServiceBusMessageId TEXT NULL;
