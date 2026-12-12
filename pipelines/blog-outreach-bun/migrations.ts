// Versions 1-3 are byte-for-byte copies of pipelines/blog-outreach/migrations/*.sql (checked by
// outreach.test.ts when that folder exists); the Python pipeline retired on 2026-11-30, so later versions
// live only here. Embedded so the bundled runner needs no files next to it. Never edit a shipped
// version: add a new one.
export type Migration = { version: number; name: string; sql: string };

export const migrations: readonly Migration[] = [
  {
    version: 1,
    name: "001_init.sql",
    sql: `-- Standard column types only (TEXT, INTEGER, REAL) so the tables move to PostgreSQL as they are.
-- Booleans are 0/1 INTEGER; timestamps are UTC ISO 8601 TEXT.
CREATE TABLE blogs (
  blog_id TEXT PRIMARY KEY,
  neighbor_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (neighbor_status IN ('unknown', 'none', 'requested', 'mutual')),
  updated_at TEXT NOT NULL
);
CREATE TABLE posts (
  post_url TEXT PRIMARY KEY,
  blog_id TEXT NOT NULL REFERENCES blogs (blog_id),
  log_no TEXT NOT NULL,
  title TEXT,
  first_seen_at TEXT NOT NULL
);
CREATE INDEX posts_blog ON posts (blog_id);
CREATE TABLE messages (
  message_id TEXT PRIMARY KEY,
  source_room TEXT NOT NULL,
  sender TEXT,
  message_text TEXT NOT NULL,
  sent_at TEXT,
  collected_at TEXT NOT NULL
);
CREATE TABLE message_posts (
  message_id TEXT NOT NULL REFERENCES messages (message_id),
  post_url TEXT NOT NULL REFERENCES posts (post_url),
  PRIMARY KEY (message_id, post_url)
);
CREATE INDEX message_posts_post ON message_posts (post_url);
CREATE TABLE scores (
  post_url TEXT PRIMARY KEY REFERENCES posts (post_url),
  food_score REAL NOT NULL,
  reels_score REAL NOT NULL,
  total_score REAL NOT NULL,
  is_ad_spam INTEGER NOT NULL DEFAULT 0 CHECK (is_ad_spam IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'eligible' CHECK (status IN ('eligible', 'filtered', 'hold')),
  reason TEXT,
  scored_at TEXT NOT NULL
);
CREATE INDEX scores_rank ON scores (status, total_score);
CREATE TABLE actions (
  action_id TEXT PRIMARY KEY,
  post_url TEXT NOT NULL REFERENCES posts (post_url),
  blog_id TEXT NOT NULL REFERENCES blogs (blog_id),
  selected_at TEXT NOT NULL,
  action_result TEXT NOT NULL DEFAULT 'pending'
    CHECK (action_result IN ('pending', 'success', 'partial', 'failed', 'skipped', 'unknown')),
  comment_text TEXT,
  note TEXT,
  finished_at TEXT
);
CREATE INDEX actions_blog ON actions (blog_id);

-- Blogs that must not be picked again: neighbors (or requested), and any blog with an action
-- that is pending or may have reached Naver. Only 'failed' and 'skipped' free the blog.
CREATE VIEW excluded_blogs AS
  SELECT blog_id FROM blogs WHERE neighbor_status IN ('requested', 'mutual')
  UNION
  SELECT blog_id FROM actions WHERE action_result IN ('pending', 'success', 'partial', 'unknown');

-- Analysis surface. No sender names, message text or comment text.
CREATE VIEW analytics_posts AS
  SELECT p.post_url, p.blog_id, p.log_no, p.title, p.first_seen_at, b.neighbor_status,
         s.food_score, s.reels_score, s.total_score, s.is_ad_spam, s.status, s.scored_at,
         (SELECT COUNT(*) FROM message_posts m WHERE m.post_url = p.post_url) AS mention_count
  FROM posts p
  JOIN blogs b ON b.blog_id = p.blog_id
  LEFT JOIN scores s ON s.post_url = p.post_url;
CREATE VIEW analytics_actions AS
  SELECT action_id, post_url, blog_id, selected_at, action_result, finished_at FROM actions;
`,
  },
  {
    version: 2,
    name: "002_action_neighbor_status.sql",
    sql: `ALTER TABLE actions ADD COLUMN neighbor_status TEXT
  CHECK (neighbor_status IN ('unknown', 'none', 'requested', 'mutual'));

DROP VIEW analytics_actions;
CREATE VIEW analytics_actions AS
  SELECT action_id, post_url, blog_id, selected_at, action_result, neighbor_status, finished_at FROM actions;
`,
  },
  {
    version: 3,
    name: "003_neighbor_request_blacklist.sql",
    sql: `ALTER TABLE blogs ADD COLUMN request_sent_at TEXT;
ALTER TABLE blogs ADD COLUMN blacklisted_at TEXT;
ALTER TABLE blogs ADD COLUMN blacklist_reason TEXT;

UPDATE blogs
SET request_sent_at = COALESCE(
  (SELECT MIN(COALESCE(a.finished_at, a.selected_at))
   FROM actions a WHERE a.blog_id = blogs.blog_id AND a.neighbor_status = 'requested'),
  updated_at
)
WHERE neighbor_status = 'requested';

CREATE INDEX blogs_request_expiry ON blogs (neighbor_status, blacklisted_at, request_sent_at);

DROP VIEW excluded_blogs;
CREATE VIEW excluded_blogs AS
  SELECT blog_id FROM blogs WHERE neighbor_status IN ('requested', 'mutual') OR blacklisted_at IS NOT NULL
  UNION
  SELECT blog_id FROM actions WHERE action_result IN ('pending', 'success', 'partial', 'unknown');

DROP VIEW analytics_posts;
CREATE VIEW analytics_posts AS
  SELECT p.post_url, p.blog_id, p.log_no, p.title, p.first_seen_at, b.neighbor_status,
         b.request_sent_at, b.blacklisted_at, b.blacklist_reason,
         s.food_score, s.reels_score, s.total_score, s.is_ad_spam, s.status, s.scored_at,
         (SELECT COUNT(*) FROM message_posts m WHERE m.post_url = p.post_url) AS mention_count
  FROM posts p
  JOIN blogs b ON b.blog_id = p.blog_id
  LEFT JOIN scores s ON s.post_url = p.post_url;

CREATE VIEW analytics_blacklist AS
  SELECT blog_id, neighbor_status, request_sent_at, blacklisted_at, blacklist_reason
  FROM blogs WHERE blacklisted_at IS NOT NULL;
`,
  },
  {
    version: 4,
    name: "004_action_slot.sql",
    sql: `-- The slot (UTC ISO 8601, to the minute) a start was given: one pick per slot is checked by equality,
-- whenever its ballots are voted. Rows from before this version keep NULL.
ALTER TABLE actions ADD COLUMN slot TEXT;
CREATE INDEX actions_slot ON actions (slot);
`,
  },
];
