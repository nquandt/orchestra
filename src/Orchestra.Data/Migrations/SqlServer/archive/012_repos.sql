-- Repo registry + project repo sets (spec/openspecs/projects-and-repos.md).
-- Backfills one Repo per distinct non-empty Projects.RepoUrl and links it.

IF OBJECT_ID('Repos', 'U') IS NULL
BEGIN
    CREATE TABLE Repos (
        Id NVARCHAR(12) NOT NULL,
        Name NVARCHAR(255) NOT NULL,
        Url NVARCHAR(1000) NOT NULL,
        DefaultBranch NVARCHAR(255) NOT NULL CONSTRAINT DF_Repos_DefaultBranch DEFAULT 'main',
        CredentialName NVARCHAR(255) NULL,
        Provider NVARCHAR(50) NOT NULL CONSTRAINT DF_Repos_Provider DEFAULT 'unknown',
        Description NVARCHAR(2000) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Repos_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_Repos PRIMARY KEY (Id),
        CONSTRAINT UQ_Repos_Name UNIQUE (Name)
    );
END

IF OBJECT_ID('ProjectRepos', 'U') IS NULL
BEGIN
    CREATE TABLE ProjectRepos (
        ProjectId NVARCHAR(12) NOT NULL,
        RepoId NVARCHAR(12) NOT NULL,
        CONSTRAINT PK_ProjectRepos PRIMARY KEY (ProjectId, RepoId)
    );
END

-- Backfill: one repo per distinct RepoUrl across existing projects.
-- NormUrl: trimmed, trailing '/' stripped, lowercased — the dedupe + join key.
;WITH Normalized AS (
    SELECT
        Id AS ProjectId,
        RepoUrl,
        Branch,
        LOWER(CASE WHEN RIGHT(RTRIM(LTRIM(RepoUrl)), 1) = '/'
                   THEN LEFT(RTRIM(LTRIM(RepoUrl)), LEN(RTRIM(LTRIM(RepoUrl))) - 1)
                   ELSE RTRIM(LTRIM(RepoUrl)) END) AS NormUrl
    FROM Projects
    WHERE RepoUrl IS NOT NULL AND LTRIM(RTRIM(RepoUrl)) <> ''
),
DistinctUrls AS (
    SELECT NormUrl,
        MIN(RepoUrl) AS RepoUrl,
        MIN(Branch) AS Branch,
        ROW_NUMBER() OVER (ORDER BY NormUrl) AS Seq
    FROM Normalized
    GROUP BY NormUrl
)
INSERT INTO Repos (Id, Name, Url, DefaultBranch, Provider)
SELECT
    LEFT(LOWER(REPLACE(CAST(NEWID() AS NVARCHAR(36)), '-', '')), 12),
    -- slug from the tail of the normalized URL, suffixed for uniqueness
    LEFT(REPLACE(REPLACE(REPLACE(
        REVERSE(LEFT(REVERSE(REPLACE(NormUrl, '.git', '')),
            CHARINDEX('/', REVERSE(REPLACE(NormUrl, '.git', '')) + '/') - 1)),
        ' ', '-'), '.', '-'), '_', '-')
        + '-' + CAST(Seq AS NVARCHAR(12)), 255),
    RTRIM(LTRIM(RepoUrl)),
    Branch,
    CASE
        WHEN NormUrl LIKE '%github.com%' THEN 'github'
        WHEN NormUrl LIKE '%dev.azure.com%' OR NormUrl LIKE '%visualstudio.com%' THEN 'ado'
        ELSE 'unknown'
    END
FROM DistinctUrls d
WHERE NOT EXISTS (
    SELECT 1 FROM Repos r
    WHERE LOWER(CASE WHEN RIGHT(RTRIM(LTRIM(r.Url)), 1) = '/'
                     THEN LEFT(RTRIM(LTRIM(r.Url)), LEN(RTRIM(LTRIM(r.Url))) - 1)
                     ELSE RTRIM(LTRIM(r.Url)) END) = d.NormUrl);

-- Link every project to the repo matching its (normalized) RepoUrl.
INSERT INTO ProjectRepos (ProjectId, RepoId)
SELECT p.Id, r.Id
FROM Projects p
JOIN Repos r
    ON LOWER(CASE WHEN RIGHT(RTRIM(LTRIM(r.Url)), 1) = '/'
                  THEN LEFT(RTRIM(LTRIM(r.Url)), LEN(RTRIM(LTRIM(r.Url))) - 1)
                  ELSE RTRIM(LTRIM(r.Url)) END)
     = LOWER(CASE WHEN RIGHT(RTRIM(LTRIM(p.RepoUrl)), 1) = '/'
                  THEN LEFT(RTRIM(LTRIM(p.RepoUrl)), LEN(RTRIM(LTRIM(p.RepoUrl))) - 1)
                  ELSE RTRIM(LTRIM(p.RepoUrl)) END)
WHERE LTRIM(RTRIM(p.RepoUrl)) <> ''
  AND NOT EXISTS (SELECT 1 FROM ProjectRepos pr WHERE pr.ProjectId = p.Id AND pr.RepoId = r.Id);
