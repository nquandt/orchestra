-- Replace ambiguous branch sentinel "default" with "__default__".
-- "default" may be a real branch name; "__default__" means resolve from remote/project.

UPDATE Jobs SET Branch = '__default__' WHERE Branch = 'default';
UPDATE Projects SET Branch = '__default__' WHERE Branch = 'default';
