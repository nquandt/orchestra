-- Multi-repo jobs/sessions (spec/openspecs/projects-and-repos.md Phase C /
-- web-portal-agent.md Phase W4): denormalized repo snapshot per job, JSON
-- [{name,url,branch,credentialName,description}]. NULL = legacy single-repo
-- job described by RepoUrl/Branch.
IF COL_LENGTH('Jobs', 'ReposJson') IS NULL
BEGIN
    ALTER TABLE Jobs ADD ReposJson NVARCHAR(MAX) NULL;
END
