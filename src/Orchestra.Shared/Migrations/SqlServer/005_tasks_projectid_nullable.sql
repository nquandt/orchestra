-- Step 1: Ensure root project exists
DECLARE @RootId NVARCHAR(12) = '000000000000';
IF NOT EXISTS (SELECT 1 FROM Projects WHERE Id = @RootId)
    INSERT INTO Projects (Id, Name, RepoUrl, Branch, DefaultModel, DefaultMode, CreatedAt)
    VALUES (@RootId, N'Unscoped', N'', N'main', N'gpt-5.4-nano', N'wait-for-human', GETUTCDATE());

-- Step 2: Fill any NULL ProjectIds with root
UPDATE Tasks SET ProjectId = @RootId WHERE ProjectId IS NULL OR LTRIM(RTRIM(ProjectId)) = '';

-- Step 3: Safely make ProjectId NOT NULL
BEGIN TRY
    -- Drop FK if exists
    IF EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE CONSTRAINT_NAME = 'FK_Tasks_Projects_ProjectId')
        ALTER TABLE Tasks DROP CONSTRAINT FK_Tasks_Projects_ProjectId;
    
    -- Drop index if exists  
    IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Tasks_ProjectId' AND object_id = OBJECT_ID('Tasks'))
        DROP INDEX IX_Tasks_ProjectId ON Tasks;
    
    -- Make column NOT NULL (only if not already)
    IF EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'Tasks' AND COLUMN_NAME = 'ProjectId' AND IS_NULLABLE = 'YES')
        ALTER TABLE Tasks ALTER COLUMN ProjectId NVARCHAR(12) NOT NULL;
    
    -- Recreate index
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Tasks_ProjectId' AND object_id = OBJECT_ID('Tasks'))
        CREATE INDEX IX_Tasks_ProjectId ON Tasks (ProjectId);
    
    -- Recreate FK
    IF NOT EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE CONSTRAINT_NAME = 'FK_Tasks_Projects_ProjectId')
        ALTER TABLE Tasks ADD CONSTRAINT FK_Tasks_Projects_ProjectId FOREIGN KEY (ProjectId) REFERENCES Projects(Id);
END TRY
BEGIN CATCH
    -- Log but don't fail on constraint issues - might be in inconsistent state
    PRINT 'Note: Constraint operations may have encountered existing state';
END CATCH
