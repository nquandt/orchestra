-- Update default model for existing projects (was gpt-5.4-nano)
UPDATE Projects
SET DefaultModel = 'DeepSeek-V4-Flash'
WHERE DefaultModel = 'gpt-5.4-nano';
