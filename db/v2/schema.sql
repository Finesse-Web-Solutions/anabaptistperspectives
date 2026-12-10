-- Stage 1 structured content schema (DRAFT, pending sign-off; see docs/stage1-schema.md).
-- Kept outside drizzle/ on purpose so the live site never applies it before approval.
-- SQLite / Cloudflare D1 compatible. Dates are ISO-8601 text in UTC.

PRAGMA foreign_keys = ON;

CREATE TABLE media (
  id            TEXT PRIMARY KEY,
  url           TEXT,                 -- external URL (WordPress media host) until copied to R2
  r2_key        TEXT,                 -- set once the file lives in AP's own bucket
  mime          TEXT,
  width         INTEGER,
  height        INTEGER,
  alt           TEXT NOT NULL DEFAULT '',
  caption       TEXT NOT NULL DEFAULT '',
  credit        TEXT NOT NULL DEFAULT '',
  wp_media_id   INTEGER UNIQUE,
  created_at    TEXT NOT NULL
);

CREATE TABLE people (
  id              TEXT PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,
  path            TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  sort_name       TEXT NOT NULL,
  photo_media_id  TEXT REFERENCES media(id),
  bio_html        TEXT NOT NULL DEFAULT '',
  role_category   TEXT NOT NULL DEFAULT 'contributor'
                  CHECK (role_category IN ('staff','board','advisor','contributor')),
  role_title      TEXT NOT NULL DEFAULT '',
  email           TEXT NOT NULL DEFAULT '',   -- internal only, never rendered publicly
  phone           TEXT NOT NULL DEFAULT '',   -- internal only
  website         TEXT NOT NULL DEFAULT '',
  show_on_about   INTEGER NOT NULL DEFAULT 0,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  wp_user_id      INTEGER UNIQUE,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE series (
  id              TEXT PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,
  path            TEXT NOT NULL UNIQUE,
  title           TEXT NOT NULL,
  description_html TEXT NOT NULL DEFAULT '',
  cover_media_id  TEXT REFERENCES media(id),
  kind            TEXT NOT NULL DEFAULT 'series' CHECK (kind IN ('series','lecture_series','documentary')),
  sort            TEXT NOT NULL DEFAULT 'position' CHECK (sort IN ('position','date')),
  wp_term_id      INTEGER UNIQUE
);

CREATE TABLE items (
  id                  TEXT PRIMARY KEY,
  type                TEXT NOT NULL CHECK (type IN
                        ('episode','partner_episode','series_lecture','other_series','essay','clip','origins_episode')),
  code                TEXT UNIQUE,          -- 348, P115, DS01; NULL while a duplicate awaits review
  legacy_code         TEXT,                 -- the value WordPress had, always kept
  code_prefix         TEXT NOT NULL DEFAULT '',
  code_number         INTEGER,
  slug                TEXT NOT NULL,
  path                TEXT NOT NULL UNIQUE, -- canonical URL, e.g. /episodes/<slug>/
  title               TEXT NOT NULL,
  short_title         TEXT NOT NULL DEFAULT '',
  blurb               TEXT NOT NULL DEFAULT '',
  description_html    TEXT NOT NULL DEFAULT '',
  body_html           TEXT NOT NULL DEFAULT '',
  cover_media_id      TEXT REFERENCES media(id),
  youtube_url         TEXT NOT NULL DEFAULT '',
  captivate_guid      TEXT NOT NULL DEFAULT '',
  audio_embed_url     TEXT NOT NULL DEFAULT '',
  mp3_url             TEXT NOT NULL DEFAULT '',
  narration_audio_url TEXT NOT NULL DEFAULT '',
  runtime_seconds     INTEGER,
  date_range_label    TEXT NOT NULL DEFAULT '',
  series_id           TEXT REFERENCES series(id),
  series_position     INTEGER,
  parent_item_id      TEXT REFERENCES items(id),
  publish_at          TEXT,
  revised_at          TEXT,
  status              TEXT NOT NULL CHECK (status IN ('draft','scheduled','published','unpublished')),
  phone_line          INTEGER NOT NULL DEFAULT 0,
  seo_title           TEXT NOT NULL DEFAULT '',
  seo_description     TEXT NOT NULL DEFAULT '',
  share_media_id      TEXT REFERENCES media(id),
  wp_id               INTEGER,
  wp_type             TEXT,
  version             INTEGER NOT NULL DEFAULT 1,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  UNIQUE (wp_type, wp_id)
);
CREATE INDEX items_type_publish_idx ON items(type, status, publish_at);
CREATE INDEX items_series_idx ON items(series_id, series_position);
CREATE INDEX items_code_sort_idx ON items(code_prefix, code_number);
CREATE INDEX items_parent_idx ON items(parent_item_id);

CREATE TABLE item_people (
  item_id   TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES people(id),
  role      TEXT NOT NULL CHECK (role IN ('host','guest','author','narrator','contributor')),
  position  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, person_id, role)
);
CREATE INDEX item_people_person_idx ON item_people(person_id, role);

CREATE TABLE terms (
  id              TEXT PRIMARY KEY,
  taxonomy        TEXT NOT NULL CHECK (taxonomy IN ('tag','category','season','collection')),
  slug            TEXT NOT NULL,
  name            TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  merged_into_id  TEXT REFERENCES terms(id),
  wp_term_id      INTEGER,
  UNIQUE (taxonomy, slug)
);

CREATE TABLE item_terms (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  term_id TEXT NOT NULL REFERENCES terms(id),
  PRIMARY KEY (item_id, term_id)
);
CREATE INDEX item_terms_term_idx ON item_terms(term_id);

CREATE TABLE attachments (
  id          TEXT PRIMARY KEY,
  item_id     TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('pdf','download','link')),
  media_id    TEXT REFERENCES media(id),
  url         TEXT NOT NULL DEFAULT '',
  label       TEXT NOT NULL DEFAULT '',
  embeddable  INTEGER NOT NULL DEFAULT 0,
  position    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE transcripts (
  item_id       TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  source        TEXT NOT NULL CHECK (source IN ('captivate','staff','auto')),
  source_url    TEXT NOT NULL DEFAULT '',
  text          TEXT,                 -- filled when fetched or transcribed
  segments_json TEXT,
  updated_at    TEXT NOT NULL
);

CREATE TABLE field_approvals (
  item_id     TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  field       TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  value_hash  TEXT NOT NULL,          -- approval lapses when the field's value changes
  PRIMARY KEY (item_id, field)
);

CREATE TABLE redirects (
  from_path   TEXT PRIMARY KEY,       -- a path, or an anchored regex when match = 'regex'
  match       TEXT NOT NULL DEFAULT 'exact' CHECK (match IN ('exact', 'regex')), -- exact rules win; regex rules are checked after
  to_path     TEXT,                   -- path or absolute URL ($1 etc. for regex captures); NULL with code 410
  code        INTEGER NOT NULL CHECK (code IN (301, 302, 410)),
  reason      TEXT NOT NULL,
  needs_review INTEGER NOT NULL DEFAULT 0,
  hits        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE TABLE item_drafts (
  item_id     TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  payload     TEXT NOT NULL,          -- full item snapshot incl. people, terms, attachments
  base_version INTEGER NOT NULL,
  updated_by  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE item_revisions (
  item_id     TEXT NOT NULL,
  version     INTEGER NOT NULL,
  payload     TEXT NOT NULL,
  action      TEXT NOT NULL,          -- import, save, publish, unpublish, restore
  actor       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (item_id, version)
);

-- Anabaptist Origins
CREATE TABLE origins_locations (
  id              TEXT PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  subtitle        TEXT NOT NULL DEFAULT '',
  country         TEXT NOT NULL DEFAULT '',
  lat             REAL NOT NULL,
  lng             REAL NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  story_json      TEXT NOT NULL DEFAULT '[]',   -- paragraphs
  excerpt         TEXT NOT NULL DEFAULT '',
  excerpt_source_json TEXT,
  visit           TEXT NOT NULL DEFAULT '',
  facts_json      TEXT NOT NULL DEFAULT '[]',
  sources_json    TEXT NOT NULL DEFAULT '[]',
  sort_order      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE origins_location_photos (
  location_id TEXT NOT NULL REFERENCES origins_locations(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  src         TEXT NOT NULL,
  caption     TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (location_id, position)
);

CREATE TABLE origins_location_videos (
  location_id   TEXT NOT NULL REFERENCES origins_locations(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL,
  item_id       TEXT REFERENCES items(id),
  youtube_id    TEXT NOT NULL,
  start_seconds INTEGER NOT NULL DEFAULT 0,
  chapter       TEXT NOT NULL DEFAULT '',
  title         TEXT NOT NULL DEFAULT '',
  image         TEXT NOT NULL DEFAULT '',
  relationship  TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (location_id, position)
);

CREATE TABLE origins_gallery (
  id          TEXT PRIMARY KEY,
  image       TEXT NOT NULL,
  full        TEXT NOT NULL,
  caption     TEXT NOT NULL DEFAULT '',
  location_id TEXT REFERENCES origins_locations(id),
  item_id     TEXT REFERENCES items(id),
  sort_order  INTEGER NOT NULL
);

CREATE TABLE origins_blocks (               -- About and Reading list / resources copy
  section     TEXT NOT NULL CHECK (section IN ('about','resources')),
  position    INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('heading','paragraph')),
  text        TEXT NOT NULL,
  PRIMARY KEY (section, position)
);

CREATE TABLE origins_timeline (
  id          TEXT PRIMARY KEY,
  year_label  TEXT NOT NULL,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  location_id TEXT REFERENCES origins_locations(id),
  item_id     TEXT REFERENCES items(id),
  sort_order  INTEGER NOT NULL
);

-- Schema only until April
CREATE TABLE comments (
  id          TEXT PRIMARY KEY,
  item_id     TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  email       TEXT NOT NULL,
  body        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','spam')),
  ip_hash     TEXT NOT NULL DEFAULT '',
  approved_by TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX comments_item_idx ON comments(item_id, status);

-- WordPress pages and supporters updates kept for reference after switchover. Not served
-- publicly: static pages are rebuilt by hand, retired ones redirect. Josh can compare a
-- rebuilt page against its original, and nothing is lost when WordPress is shut down.
CREATE TABLE archived_pages (
  path         TEXT PRIMARY KEY,        -- old URL path
  wp_type      TEXT NOT NULL,           -- page | supporters_update
  wp_id        INTEGER NOT NULL,
  title        TEXT NOT NULL,
  html         TEXT NOT NULL,           -- rendered WordPress content, as published
  published_at TEXT,
  modified_at  TEXT,
  disposition  TEXT NOT NULL CHECK (disposition IN ('rebuilt', 'retired', 'junk')),
  now_at       TEXT                     -- where the old URL goes in the new site
);
