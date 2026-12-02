-- 账号自己的首页对话，独立于工单留言。
CREATE TABLE IF NOT EXISTS leader_chat_turn (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES sys_user(id),
    user_message TEXT NOT NULL,
    reply TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'complete', 'failed')),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS leader_chat_by_user ON leader_chat_turn(user_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS leader_chat_one_pending ON leader_chat_turn(user_id) WHERE status = 'pending';

-- 旧版未原子登记的 pending turn 没有可确认的工单；新版 turn 与工单同一事务提交。
UPDATE leader_chat_turn SET status = 'failed', reply = '回复因服务重启中断，请重试'
WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS native_vika_order (
    platform_task_id INTEGER PRIMARY KEY REFERENCES task(id),
    chat_request_id TEXT UNIQUE REFERENCES leader_chat_turn(request_id),
    stage TEXT NOT NULL DEFAULT 'pending',
    finished INTEGER NOT NULL DEFAULT 0,
    queued_at_ms INTEGER NOT NULL
);
