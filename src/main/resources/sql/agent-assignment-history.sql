-- Keep the current execution configuration in agent_task_context. The separate
-- append-only ledger survives reassignment, including while an older WAR runs.
CREATE TABLE IF NOT EXISTS agent_task_context_history (
    id INTEGER PRIMARY KEY,
    space_id INTEGER,
    task_id INTEGER NOT NULL,
    employee_id INTEGER NOT NULL,
    system_prompt TEXT,
    tools TEXT,
    memory_enabled INTEGER,
    temperature REAL,
    max_tokens INTEGER,
    concurrency_limit INTEGER,
    daily_task_limit INTEGER,
    dispatch_mode TEXT,
    history_context TEXT,
    execution_context TEXT,
    create_time DATETIME
)@@

CREATE INDEX IF NOT EXISTS ix_agent_assignment_employee_time
    ON agent_task_context_history(employee_id, create_time)@@

-- Backfill only snapshots we actually have; overwritten older snapshots cannot be reconstructed.
INSERT OR IGNORE INTO agent_task_context_history
    (id, space_id, task_id, employee_id, system_prompt, tools, memory_enabled,
     temperature, max_tokens, concurrency_limit, daily_task_limit, dispatch_mode,
     history_context, execution_context, create_time)
    SELECT id, space_id, task_id, employee_id, system_prompt, tools, memory_enabled,
           temperature, max_tokens, concurrency_limit, daily_task_limit, dispatch_mode,
           history_context, execution_context, create_time
    FROM agent_task_context@@

-- Record the snapshot in the assignment's transaction, but retain it when
-- a later assignment replaces the current row.
CREATE TRIGGER IF NOT EXISTS record_agent_assignment
    AFTER INSERT ON agent_task_context
BEGIN
    INSERT INTO agent_task_context_history
        (id, space_id, task_id, employee_id, system_prompt, tools, memory_enabled,
         temperature, max_tokens, concurrency_limit, daily_task_limit, dispatch_mode,
         history_context, execution_context, create_time)
    VALUES
        (NEW.id, NEW.space_id, NEW.task_id, NEW.employee_id, NEW.system_prompt,
         NEW.tools, NEW.memory_enabled, NEW.temperature, NEW.max_tokens,
         NEW.concurrency_limit, NEW.daily_task_limit, NEW.dispatch_mode,
         NEW.history_context, NEW.execution_context, NEW.create_time);
END@@
