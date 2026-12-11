export const CLOUD_SCHEMA_SQL = `-- Aura Cloud Analytics D1 Schema (Normalized + Minimal-Index Write-Optimized)

CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  device_name TEXT NOT NULL,
  platform TEXT NOT NULL,
  agent_version TEXT NOT NULL,
  harnesses_json TEXT NOT NULL DEFAULT '[]',
  last_sync_at INTEGER NOT NULL DEFAULT 0,
  total_requests INTEGER NOT NULL DEFAULT 0,
  total_sessions INTEGER NOT NULL DEFAULT 0,
  min_hot_ts INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sessions (
  device_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  parent_conversation_id TEXT NOT NULL DEFAULT '',
  is_subagent INTEGER NOT NULL DEFAULT 0,
  agent_name TEXT NOT NULL DEFAULT '',
  project_key TEXT NOT NULL DEFAULT '',
  project_name TEXT NOT NULL DEFAULT '',
  last_modified_time TEXT NOT NULL DEFAULT '',
  last_ts INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  in_tok INTEGER NOT NULL DEFAULT 0,
  out_tok INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  think_tok INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  avg_ttft_sec REAL NOT NULL DEFAULT 0,
  weighted_tps INTEGER NOT NULL DEFAULT 0,
  cache_efficiency REAL NOT NULL DEFAULT 0,
  break_count INTEGER NOT NULL DEFAULT 0,
  subagent_count INTEGER NOT NULL DEFAULT 0,
  models_csv TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (device_id, conversation_id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_ts ON sessions(last_ts DESC, device_id, conversation_id);
CREATE INDEX IF NOT EXISTS idx_sessions_source_ts ON sessions(source, last_ts DESC);

-- Normalized hot requests table: session metadata (title, project_name, parent, agent_name)
-- lives in \`sessions\` to cut storage & write amplification by >55%.
CREATE TABLE IF NOT EXISTS requests (
  device_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  gen_seq INTEGER NOT NULL,
  request_id TEXT NOT NULL,
  source TEXT NOT NULL,
  project_key TEXT NOT NULL DEFAULT '',
  step_idx INTEGER NOT NULL DEFAULT 0,
  user_turn_idx INTEGER NOT NULL DEFAULT 0,
  ts INTEGER NOT NULL DEFAULT 0,
  date_key TEXT NOT NULL DEFAULT '',
  hour_key TEXT NOT NULL DEFAULT '',
  account TEXT NOT NULL DEFAULT '',
  model_id TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL DEFAULT '',
  in_tok INTEGER NOT NULL DEFAULT 0,
  out_tok INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  think_tok INTEGER NOT NULL DEFAULT 0,
  resp_tok INTEGER NOT NULL DEFAULT 0,
  ctx INTEGER NOT NULL DEFAULT 0,
  ctx_limit INTEGER NOT NULL DEFAULT 0,
  ctx_pct REAL NOT NULL DEFAULT 0,
  ttft_sec REAL NOT NULL DEFAULT 0,
  stream_sec REAL NOT NULL DEFAULT 0,
  tot_dur REAL NOT NULL DEFAULT 0,
  tps INTEGER NOT NULL DEFAULT 0,
  eff_out_tok INTEGER NOT NULL DEFAULT 0,
  eff_sec REAL NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  cache_hit_pct REAL,
  cache_tier TEXT NOT NULL DEFAULT 'neutral',
  is_cache_break INTEGER NOT NULL DEFAULT 0,
  tool_count INTEGER NOT NULL DEFAULT 0,
  tools_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (device_id, conversation_id, gen_seq)
);

-- Keep strictly 2 secondary indexes to stay well within D1 Free daily row-write limits.
CREATE INDEX IF NOT EXISTS idx_req_ts ON requests(ts DESC, device_id, conversation_id, gen_seq);
CREATE INDEX IF NOT EXISTS idx_req_conv ON requests(conversation_id, gen_seq);

CREATE TABLE IF NOT EXISTS archive_manifests (
  device_id TEXT NOT NULL,
  month_key TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  min_ts INTEGER NOT NULL DEFAULT 0,
  max_ts INTEGER NOT NULL DEFAULT 0,
  byte_size INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (device_id, month_key)
);

CREATE TABLE IF NOT EXISTS kv_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);
`;
