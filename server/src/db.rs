use chrono::Utc;
use rand::Rng;
use serde::Serialize;
use sqlx::{
    postgres::PgPoolOptions,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    PgPool, Row, SqlitePool,
};
use std::str::FromStr;

#[derive(Clone)]
pub enum Db {
    Sqlite(SqlitePool),
    Postgres(PgPool),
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

macro_rules! on_pool {
    ($self:expr, $pool:ident => $body:expr) => {
        match $self {
            Db::Sqlite($pool) => $body,
            Db::Postgres($pool) => $body,
        }
    };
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
    pub async fn connect_postgres(database_url: &str) -> Result<Self, sqlx::Error> {
        let pool = PgPoolOptions::new()
            .max_connections(5)
            .connect(database_url)
            .await?;
        let db = Self::Postgres(pool);
        db.init_schema().await?;
        Ok(db)
    }

    pub async fn open_sqlite(path: &str) -> Result<Self, sqlx::Error> {
        let opts = SqliteConnectOptions::from_str(&format!("sqlite://{path}"))?
            .create_if_missing(true)
            .foreign_keys(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .connect_with(opts)
            .await?;
        sqlx::query("PRAGMA journal_mode = WAL;").execute(&pool).await?;
        let db = Self::Sqlite(pool);
        db.init_schema().await?;
        Ok(db)
    }

    pub async fn open_in_memory() -> Result<Self, sqlx::Error> {
        let opts = SqliteConnectOptions::from_str("sqlite::memory:")?.foreign_keys(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opts)
            .await?;
        let db = Self::Sqlite(pool);
        db.init_schema().await?;
        Ok(db)
    }

    async fn init_schema(&self) -> Result<(), sqlx::Error> {
        let stmts: &[&str] = match self {
            Db::Sqlite(_) => &[
                "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS servers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, invite_code TEXT UNIQUE NOT NULL, owner_id INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS server_members (server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'member', joined_at TEXT NOT NULL, PRIMARY KEY (server_id, user_id))",
                "CREATE TABLE IF NOT EXISTS channels (id INTEGER PRIMARY KEY AUTOINCREMENT, server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('text', 'voice')), created_at TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id), content TEXT NOT NULL, created_at TEXT NOT NULL)",
                "CREATE INDEX IF NOT EXISTS idx_messages_channel_id ON messages(channel_id, id DESC)",
            ],
            Db::Postgres(_) => &[
                "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS users (id BIGSERIAL PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS servers (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, invite_code TEXT UNIQUE NOT NULL, owner_id BIGINT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS server_members (server_id BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'member', joined_at TEXT NOT NULL, PRIMARY KEY (server_id, user_id))",
                "CREATE TABLE IF NOT EXISTS channels (id BIGSERIAL PRIMARY KEY, server_id BIGINT NOT NULL REFERENCES servers(id) ON DELETE CASCADE, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('text', 'voice')), created_at TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS messages (id BIGSERIAL PRIMARY KEY, channel_id BIGINT NOT NULL REFERENCES channels(id) ON DELETE CASCADE, user_id BIGINT NOT NULL REFERENCES users(id), content TEXT NOT NULL, created_at TEXT NOT NULL)",
                "CREATE INDEX IF NOT EXISTS idx_messages_channel_id ON messages(channel_id, id DESC)",
            ],
        };

        for sql in stmts {
            on_pool!(self, pool => { sqlx::query(sql).execute(pool).await?; });
        }
        Ok(())
    }

    pub async fn get_or_create_jwt_secret(&self) -> Result<String, sqlx::Error> {
        let existing: Option<String> = on_pool!(
            self,
            pool => sqlx::query_scalar("SELECT value FROM meta WHERE key = 'jwt_secret'")
                .fetch_optional(pool)
                .await?
        );
        if let Some(secret) = existing {
            return Ok(secret);
        }
        let secret = generate_secret();
        on_pool!(
            self,
            pool => {
                sqlx::query(
                    "INSERT INTO meta (key, value) VALUES ('jwt_secret', $1) ON CONFLICT (key) DO NOTHING"
                )
                .bind(&secret)
                .execute(pool)
                .await?;
            }
        );
        let final_secret: String = on_pool!(
            self,
            pool => sqlx::query_scalar("SELECT value FROM meta WHERE key = 'jwt_secret'")
                .fetch_one(pool)
                .await?
        );
        Ok(final_secret)
    }

    pub async fn create_user(&self, username: &str, password_hash: &str) -> Result<User, sqlx::Error> {
        let now = Utc::now().to_rfc3339();
        let id: i64 = on_pool!(
            self,
            pool => sqlx::query_scalar(
                "INSERT INTO users (username, password_hash, created_at) VALUES ($1, $2, $3) RETURNING id"
            )
            .bind(username)
            .bind(password_hash)
            .bind(&now)
            .fetch_one(pool)
            .await?
        );
        Ok(User {
            id,
            username: username.to_string(),
            created_at: now,
        })
    }

    pub async fn find_user_by_username(
        &self,
        username: &str,
    ) -> Result<Option<(User, String)>, sqlx::Error> {
        let res = on_pool!(
            self,
            pool => sqlx::query(
                "SELECT id, username, created_at, password_hash FROM users WHERE LOWER(username) = LOWER($1)"
            )
            .bind(username)
            .fetch_optional(pool)
            .await?
            .map(|r| {
                (
                    User {
                        id: r.get(0),
                        username: r.get(1),
                        created_at: r.get(2),
                    },
                    r.get(3),
                )
            })
        );
        Ok(res)
    }

    pub async fn find_user_by_id(&self, user_id: i64) -> Result<Option<User>, sqlx::Error> {
        let res = on_pool!(
            self,
            pool => sqlx::query("SELECT id, username, created_at FROM users WHERE id = $1")
                .bind(user_id)
                .fetch_optional(pool)
                .await?
                .map(|r| User {
                    id: r.get(0),
                    username: r.get(1),
                    created_at: r.get(2),
                })
        );
        Ok(res)
    }

    pub async fn create_server(
        &self,
        name: &str,
        owner_id: i64,
    ) -> Result<(Server, Vec<Channel>), sqlx::Error> {
        let now = Utc::now().to_rfc3339();
        let mut invite_code = generate_invite_code();
        for _ in 0..5 {
            let exists: bool = on_pool!(
                self,
                pool => sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM servers WHERE invite_code = $1)"
                )
                .bind(&invite_code)
                .fetch_one(pool)
                .await?
            );
            if !exists {
                break;
            }
            invite_code = generate_invite_code();
        }

        let server_id: i64 = on_pool!(
            self,
            pool => sqlx::query_scalar(
                "INSERT INTO servers (name, invite_code, owner_id, created_at) VALUES ($1, $2, $3, $4) RETURNING id"
            )
            .bind(name)
            .bind(&invite_code)
            .bind(owner_id)
            .bind(&now)
            .fetch_one(pool)
            .await?
        );

        on_pool!(
            self,
            pool => {
                sqlx::query(
                    "INSERT INTO server_members (server_id, user_id, role, joined_at) VALUES ($1, $2, 'owner', $3)"
                )
                .bind(server_id)
                .bind(owner_id)
                .bind(&now)
                .execute(pool)
                .await?;
            }
        );

        let text_id: i64 = on_pool!(
            self,
            pool => sqlx::query_scalar(
                "INSERT INTO channels (server_id, name, kind, created_at) VALUES ($1, 'general', 'text', $2) RETURNING id"
            )
            .bind(server_id)
            .bind(&now)
            .fetch_one(pool)
            .await?
        );

        let voice_id: i64 = on_pool!(
            self,
            pool => sqlx::query_scalar(
                "INSERT INTO channels (server_id, name, kind, created_at) VALUES ($1, 'General Voice', 'voice', $2) RETURNING id"
            )
            .bind(server_id)
            .bind(&now)
            .fetch_one(pool)
            .await?
        );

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

    pub async fn list_user_servers(&self, user_id: i64) -> Result<Vec<Server>, sqlx::Error> {
        let servers = on_pool!(
            self,
            pool => sqlx::query(
                "SELECT s.id, s.name, s.invite_code, s.owner_id, s.created_at
                 FROM servers s
                 INNER JOIN server_members m ON m.server_id = s.id
                 WHERE m.user_id = $1
                 ORDER BY s.id ASC"
            )
            .bind(user_id)
            .fetch_all(pool)
            .await?
            .into_iter()
            .map(|r| Server {
                id: r.get(0),
                name: r.get(1),
                invite_code: r.get(2),
                owner_id: r.get(3),
                created_at: r.get(4),
            })
            .collect()
        );
        Ok(servers)
    }

    pub async fn join_server_by_invite(
        &self,
        invite_code: &str,
        user_id: i64,
    ) -> Result<Option<Server>, sqlx::Error> {
        let now = Utc::now().to_rfc3339();
        let srv = on_pool!(
            self,
            pool => sqlx::query(
                "SELECT id, name, invite_code, owner_id, created_at FROM servers WHERE LOWER(invite_code) = LOWER($1)"
            )
            .bind(invite_code)
            .fetch_optional(pool)
            .await?
            .map(|r| Server {
                id: r.get(0),
                name: r.get(1),
                invite_code: r.get(2),
                owner_id: r.get(3),
                created_at: r.get(4),
            })
        );

        let Some(srv) = srv else {
            return Ok(None);
        };

        on_pool!(
            self,
            pool => {
                sqlx::query(
                    "INSERT INTO server_members (server_id, user_id, role, joined_at) VALUES ($1, $2, 'member', $3)
                     ON CONFLICT (server_id, user_id) DO NOTHING"
                )
                .bind(srv.id)
                .bind(user_id)
                .bind(&now)
                .execute(pool)
                .await?;
            }
        );

        Ok(Some(srv))
    }

    pub async fn is_server_member(&self, server_id: i64, user_id: i64) -> Result<bool, sqlx::Error> {
        on_pool!(
            self,
            pool => sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2)"
            )
            .bind(server_id)
            .bind(user_id)
            .fetch_one(pool)
            .await
        )
    }

    pub async fn list_server_member_ids(&self, server_id: i64) -> Result<Vec<i64>, sqlx::Error> {
        on_pool!(
            self,
            pool => sqlx::query_scalar("SELECT user_id FROM server_members WHERE server_id = $1")
                .bind(server_id)
                .fetch_all(pool)
                .await
        )
    }

    pub async fn list_channels(&self, server_id: i64) -> Result<Vec<Channel>, sqlx::Error> {
        let channels = on_pool!(
            self,
            pool => sqlx::query(
                "SELECT id, server_id, name, kind, created_at FROM channels WHERE server_id = $1 ORDER BY kind ASC, id ASC"
            )
            .bind(server_id)
            .fetch_all(pool)
            .await?
            .into_iter()
            .map(|r| Channel {
                id: r.get(0),
                server_id: r.get(1),
                name: r.get(2),
                kind: r.get(3),
                created_at: r.get(4),
            })
            .collect()
        );
        Ok(channels)
    }

    pub async fn create_channel(
        &self,
        server_id: i64,
        name: &str,
        kind: &str,
    ) -> Result<Channel, sqlx::Error> {
        let now = Utc::now().to_rfc3339();
        let id: i64 = on_pool!(
            self,
            pool => sqlx::query_scalar(
                "INSERT INTO channels (server_id, name, kind, created_at) VALUES ($1, $2, $3, $4) RETURNING id"
            )
            .bind(server_id)
            .bind(name)
            .bind(kind)
            .bind(&now)
            .fetch_one(pool)
            .await?
        );
        Ok(Channel {
            id,
            server_id,
            name: name.to_string(),
            kind: kind.to_string(),
            created_at: now,
        })
    }

    pub async fn get_channel(&self, channel_id: i64) -> Result<Option<Channel>, sqlx::Error> {
        let ch = on_pool!(
            self,
            pool => sqlx::query(
                "SELECT id, server_id, name, kind, created_at FROM channels WHERE id = $1"
            )
            .bind(channel_id)
            .fetch_optional(pool)
            .await?
            .map(|r| Channel {
                id: r.get(0),
                server_id: r.get(1),
                name: r.get(2),
                kind: r.get(3),
                created_at: r.get(4),
            })
        );
        Ok(ch)
    }

    pub async fn create_message(
        &self,
        channel_id: i64,
        user_id: i64,
        username: &str,
        content: &str,
    ) -> Result<Message, sqlx::Error> {
        let now = Utc::now().to_rfc3339();
        let id: i64 = on_pool!(
            self,
            pool => sqlx::query_scalar(
                "INSERT INTO messages (channel_id, user_id, content, created_at) VALUES ($1, $2, $3, $4) RETURNING id"
            )
            .bind(channel_id)
            .bind(user_id)
            .bind(content)
            .bind(&now)
            .fetch_one(pool)
            .await?
        );
        Ok(Message {
            id,
            channel_id,
            user_id,
            username: username.to_string(),
            content: content.to_string(),
            created_at: now,
        })
    }

    pub async fn list_messages(
        &self,
        channel_id: i64,
        limit: usize,
    ) -> Result<Vec<Message>, sqlx::Error> {
        let mut msgs: Vec<Message> = on_pool!(
            self,
            pool => sqlx::query(
                "SELECT m.id, m.channel_id, m.user_id, u.username, m.content, m.created_at
                 FROM messages m
                 INNER JOIN users u ON u.id = m.user_id
                 WHERE m.channel_id = $1
                 ORDER BY m.id DESC
                 LIMIT $2"
            )
            .bind(channel_id)
            .bind(limit as i64)
            .fetch_all(pool)
            .await?
            .into_iter()
            .map(|r| Message {
                id: r.get(0),
                channel_id: r.get(1),
                user_id: r.get(2),
                username: r.get(3),
                content: r.get(4),
                created_at: r.get(5),
            })
            .collect()
        );
        msgs.reverse();
        Ok(msgs)
    }

    pub async fn delete_server(&self, server_id: i64, owner_id: i64) -> Result<bool, sqlx::Error> {
        let affected: u64 = on_pool!(
            self,
            pool => sqlx::query("DELETE FROM servers WHERE id = $1 AND owner_id = $2")
                .bind(server_id)
                .bind(owner_id)
                .execute(pool)
                .await?
                .rows_affected()
        );
        Ok(affected > 0)
    }

    pub async fn get_message_with_server(
        &self,
        message_id: i64,
    ) -> Result<Option<(i64, i64, i64, i64)>, sqlx::Error> {
        let res = on_pool!(
            self,
            pool => sqlx::query(
                "SELECT m.channel_id, m.user_id, c.server_id, s.owner_id
                 FROM messages m
                 INNER JOIN channels c ON c.id = m.channel_id
                 INNER JOIN servers s ON s.id = c.server_id
                 WHERE m.id = $1"
            )
            .bind(message_id)
            .fetch_optional(pool)
            .await?
            .map(|r| (r.get(0), r.get(1), r.get(2), r.get(3)))
        );
        Ok(res)
    }

    pub async fn delete_message(&self, message_id: i64) -> Result<bool, sqlx::Error> {
        let affected: u64 = on_pool!(
            self,
            pool => sqlx::query("DELETE FROM messages WHERE id = $1")
                .bind(message_id)
                .execute(pool)
                .await?
                .rows_affected()
        );
        Ok(affected > 0)
    }
}
