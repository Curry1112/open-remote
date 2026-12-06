    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_tokens (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, platform TEXT NOT NULL, address TEXT NOT NULL,
      network TEXT NOT NULL CHECK(network IN ('easytier','tailscale','manual')),
      owner_id TEXT NOT NULL REFERENCES users(id), token_hash TEXT NOT NULL UNIQUE,
      last_seen INTEGER, created_at INTEGER NOT NULL, deleted_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS device_access (
      device_id TEXT NOT NULL REFERENCES devices(id), user_id TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY(device_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS share_codes (
      code_hash TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id), expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id),
      requester_id TEXT NOT NULL REFERENCES users(id),
      device_name TEXT NOT NULL, address TEXT NOT NULL,
      network TEXT NOT NULL CHECK(network IN ('easytier','tailscale','manual')),
      status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','ended')),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), action TEXT NOT NULL,
      actor_type TEXT NOT NULL, actor_id TEXT NOT NULL, device_id TEXT, session_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_pending ON sessions(status, created_at);
    CREATE INDEX IF NOT EXISTS sessions_requester ON sessions(requester_id);
    CREATE INDEX IF NOT EXISTS devices_owner ON devices(owner_id);
    CREATE INDEX IF NOT EXISTS audit_user ON audit_events(user_id, created_at);
