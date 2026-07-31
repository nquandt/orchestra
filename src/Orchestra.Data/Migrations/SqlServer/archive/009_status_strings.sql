-- Legacy rows stored enum ordinals as strings ('0'..'7') instead of PascalCase names.
-- Idempotent: safe to re-run; only touches numeric legacy values.

UPDATE Tasks SET Status = CASE Status
    WHEN '0' THEN 'Pending'
    WHEN '1' THEN 'Ready'
    WHEN '2' THEN 'Assigned'
    WHEN '3' THEN 'WaitingHuman'
    WHEN '4' THEN 'InReview'
    WHEN '5' THEN 'Completed'
    WHEN '6' THEN 'Failed'
    WHEN '7' THEN 'Cancelled'
    ELSE Status
END
WHERE Status IN ('0', '1', '2', '3', '4', '5', '6', '7');

UPDATE Jobs SET Status = CASE Status
    WHEN '0' THEN 'Queued'
    WHEN '1' THEN 'Provisioning'
    WHEN '2' THEN 'Running'
    WHEN '3' THEN 'Paused'
    WHEN '4' THEN 'WaitingHuman'
    WHEN '5' THEN 'Completed'
    WHEN '6' THEN 'Failed'
    WHEN '7' THEN 'Cancelled'
    ELSE Status
END
WHERE Status IN ('0', '1', '2', '3', '4', '5', '6', '7');
