-- Ensure every task has a project; unscoped tasks use the root project.
DECLARE @RootId NVARCHAR(12) = '000000000000';

IF NOT EXISTS (SELECT 1 FROM Projects WHERE Id = @RootId)
    INSERT INTO Projects (Id, Name, RepoUrl, Branch, DefaultModel, DefaultMode, CreatedAt)
    VALUES (@RootId, N'Unscoped', N'', N'main', N'gpt-5.4-nano', N'wait-for-human', GETUTCDATE());

UPDATE Tasks
SET ProjectId = @RootId
WHERE ProjectId IS NULL OR LTRIM(RTRIM(ProjectId)) = '';

IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE object_id = OBJECT_ID(N'dbo.Tasks') AND name = N'ProjectId' AND is_nullable = 1
)
BEGIN
    -- Drop foreign key constraint if it exists
    IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_Tasks_Projects_ProjectId')
        ALTER TABLE Tasks DROP CONSTRAINT FK_Tasks_Projects_ProjectId;

    -- Drop index if it exists
    IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Tasks_ProjectId' AND object_id = OBJECT_ID('Tasks'))
        DROP INDEX IX_Tasks_ProjectId ON Tasks;

    -- Alter column to NOT NULL
    ALTER TABLE Tasks ALTER COLUMN ProjectId NVARCHAR(12) NOT NULL;

    -- Recreate index
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Tasks_ProjectId' AND object_id = OBJECT_ID('Tasks'))
        CREATE INDEX IX_Tasks_ProjectId ON Tasks (ProjectId);

    -- Recreate foreign key constraint
    IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_Tasks_Projects_ProjectId')
        ALTER TABLE Tasks ADD CONSTRAINT FK_Tasks_Projects_ProjectId FOREIGN KEY (ProjectId) REFERENCES Projects(Id);
END
