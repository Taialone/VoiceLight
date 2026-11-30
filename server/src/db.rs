use chrono::Utc;
use rand::Rng;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct User {
    pub id: i64,
    pub username: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Server {
    pub id: i64,
    pub name: String,
    pub invite_code: String,
    pub owner_id: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Channel {
    pub id: i64,
    pub server_id: i64,
    pub name: String,
    pub kind: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Message {
    pub id: i64,
    pub channel_id: i64,
    pub user_id: i64,
    pub username: String,
    pub content: String,
    pub created_at: String,
}

fn generate_invite_code() -> String {
    const CHARS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut rng = rand::thread_rng();
    (0..8)
        .map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char)
        .collect()
}

fn generate_secret() -> String {
    const CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let mut rng = rand::thread_rng();
    (0..48)
        .map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char)
        .collect()
}

impl Db {
    pub fn open<P: AsRef<Path>>(path: P) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.init_schema()?;
        Ok(db)
    }

    pub fn open_in_memory() -> rusqlite::Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> rusqlite::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS servers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                invite_code TEXT UNIQUE NOT NULL,
                owner_id INTEGER NOT NULL REFERENCES users(id),
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS server_members (
                server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                role TEXT NOT NULL DEFAULT 'member',
                joined_at TEXT NOT NULL,
                PRIMARY KEY (server_id, user_id)
            );

            CREATE TABLE IF NOT EXISTS channels (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                kind TEXT NOT NULL CHECK(kind IN ('text', 'voice')),
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id),
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_messages_channel_id ON messages(channel_id, id DESC);
            ",
        )
    }

    pub fn get_or_create_jwt_secret(&self) -> rusqlite::Result<String> {
        let conn = self.conn.lock().unwrap();
        let existing: Option<String> = conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'jwt_secret'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(secret) = existing {
            return Ok(secret);
        }
        let secret = generate_secret();
        conn.execute(
            "INSERT INTO meta (key, value) VALUES ('jwt_secret', ?1)",
            params![secret],
        )?;
        Ok(secret)
    }

    pub fn create_user(&self, username: &str, password_hash: &str) -> rusqlite::Result<User> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO users (username, password_hash, created_at) VALUES (?1, ?2, ?3)",
            params![username, password_hash, now],
        )?;
        let id = conn.last_insert_rowid();
        Ok(User {
            id,
            username: username.to_string(),
            created_at: now,
        })
    }

    pub fn find_user_by_username(&self, username: &str) -> rusqlite::Result<Option<(User, String)>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, username, created_at, password_hash FROM users WHERE username = ?1 COLLATE NOCASE",
            params![username],
            |row| {
                Ok((
                    User {
                        id: row.get(0)?,
                        username: row.get(1)?,
                        created_at: row.get(2)?,
                    },
                    row.get(3)?,
                ))
            },
        )
        .optional()
    }

    pub fn find_user_by_id(&self, user_id: i64) -> rusqlite::Result<Option<User>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, username, created_at FROM users WHERE id = ?1",
            params![user_id],
            |row| {
                Ok(User {
                    id: row.get(0)?,
                    username: row.get(1)?,
                    created_at: row.get(2)?,
                })
            },
        )
        .optional()
    }

    pub fn create_server(&self, name: &str, owner_id: i64) -> rusqlite::Result<(Server, Vec<Channel>)> {
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

        let mut invite_code = generate_invite_code();
        for _ in 0..5 {
            let exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM servers WHERE invite_code = ?1)",
                params![invite_code],
                |row| row.get(0),
            )?;
            if !exists {
                break;
            }
            invite_code = generate_invite_code();
        }

        tx.execute(
            "INSERT INTO servers (name, invite_code, owner_id, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![name, invite_code, owner_id, now],
        )?;
        let server_id = tx.last_insert_rowid();

        tx.execute(
            "INSERT INTO server_members (server_id, user_id, role, joined_at) VALUES (?1, ?2, 'owner', ?3)",
            params![server_id, owner_id, now],
        )?;

        tx.execute(
            "INSERT INTO channels (server_id, name, kind, created_at) VALUES (?1, 'general', 'text', ?2)",
            params![server_id, now],
        )?;
        let text_id = tx.last_insert_rowid();

        tx.execute(
            "INSERT INTO channels (server_id, name, kind, created_at) VALUES (?1, 'General Voice', 'voice', ?2)",
            params![server_id, now],
        )?;
        let voice_id = tx.last_insert_rowid();

        tx.commit()?;

        let server = Server {
            id: server_id,
            name: name.to_string(),
            invite_code,
            owner_id,
            created_at: now.clone(),
        };
        let channels = vec![
            Channel {
                id: text_id,
                server_id,
                name: "general".to_string(),
                kind: "text".to_string(),
                created_at: now.clone(),
            },
            Channel {
                id: voice_id,
                server_id,
                name: "General Voice".to_string(),
                kind: "voice".to_string(),
                created_at: now,
            },
        ];
        Ok((server, channels))
    }

    pub fn list_user_servers(&self, user_id: i64) -> rusqlite::Result<Vec<Server>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT s.id, s.name, s.invite_code, s.owner_id, s.created_at
             FROM servers s
             INNER JOIN server_members m ON m.server_id = s.id
             WHERE m.user_id = ?1
             ORDER BY s.id ASC",
        )?;
        let rows = stmt.query_map(params![user_id], |row| {
            Ok(Server {
                id: row.get(0)?,
                name: row.get(1)?,
                invite_code: row.get(2)?,
                owner_id: row.get(3)?,
                created_at: row.get(4)?,
            })
        })?;
        rows.collect()
    }

    pub fn join_server_by_invite(&self, invite_code: &str, user_id: i64) -> rusqlite::Result<Option<Server>> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().unwrap();
        let server: Option<Server> = conn
            .query_row(
                "SELECT id, name, invite_code, owner_id, created_at FROM servers WHERE invite_code = ?1 COLLATE NOCASE",
                params![invite_code],
                |row| {
                    Ok(Server {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        invite_code: row.get(2)?,
                        owner_id: row.get(3)?,
                        created_at: row.get(4)?,
                    })
                },
            )
            .optional()?;

        if let Some(ref srv) = server {
            conn.execute(
                "INSERT OR IGNORE INTO server_members (server_id, user_id, role, joined_at) VALUES (?1, ?2, 'member', ?3)",
                params![srv.id, user_id, now],
            )?;
        }
        Ok(server)
    }

    pub fn is_server_member(&self, server_id: i64, user_id: i64) -> rusqlite::Result<bool> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM server_members WHERE server_id = ?1 AND user_id = ?2)",
            params![server_id, user_id],
            |row| row.get(0),
        )
    }

    pub fn list_server_member_ids(&self, server_id: i64) -> rusqlite::Result<Vec<i64>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT user_id FROM server_members WHERE server_id = ?1")?;
        let rows = stmt.query_map(params![server_id], |row| row.get(0))?;
        rows.collect()
    }

    pub fn list_channels(&self, server_id: i64) -> rusqlite::Result<Vec<Channel>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, server_id, name, kind, created_at FROM channels WHERE server_id = ?1 ORDER BY kind ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![server_id], |row| {
            Ok(Channel {
                id: row.get(0)?,
                server_id: row.get(1)?,
                name: row.get(2)?,
                kind: row.get(3)?,
                created_at: row.get(4)?,
            })
        })?;
        rows.collect()
    }

    pub fn create_channel(&self, server_id: i64, name: &str, kind: &str) -> rusqlite::Result<Channel> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO channels (server_id, name, kind, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![server_id, name, kind, now],
        )?;
        let id = conn.last_insert_rowid();
        Ok(Channel {
            id,
            server_id,
            name: name.to_string(),
            kind: kind.to_string(),
            created_at: now,
        })
    }

    pub fn get_channel(&self, channel_id: i64) -> rusqlite::Result<Option<Channel>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, server_id, name, kind, created_at FROM channels WHERE id = ?1",
            params![channel_id],
            |row| {
                Ok(Channel {
                    id: row.get(0)?,
                    server_id: row.get(1)?,
                    name: row.get(2)?,
                    kind: row.get(3)?,
                    created_at: row.get(4)?,
                })
            },
        )
        .optional()
    }

    pub fn create_message(&self, channel_id: i64, user_id: i64, username: &str, content: &str) -> rusqlite::Result<Message> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO messages (channel_id, user_id, content, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![channel_id, user_id, content, now],
        )?;
        let id = conn.last_insert_rowid();
        Ok(Message {
            id,
            channel_id,
            user_id,
            username: username.to_string(),
            content: content.to_string(),
            created_at: now,
        })
    }

    pub fn list_messages(&self, channel_id: i64, limit: usize) -> rusqlite::Result<Vec<Message>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT m.id, m.channel_id, m.user_id, u.username, m.content, m.created_at
             FROM messages m
             INNER JOIN users u ON u.id = m.user_id
             WHERE m.channel_id = ?1
             ORDER BY m.id DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![channel_id, limit as i64], |row| {
            Ok(Message {
                id: row.get(0)?,
                channel_id: row.get(1)?,
                user_id: row.get(2)?,
                username: row.get(3)?,
                content: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?;
        let mut msgs: Vec<Message> = rows.collect::<rusqlite::Result<_>>()?;
        msgs.reverse();
        Ok(msgs)
    }
}
