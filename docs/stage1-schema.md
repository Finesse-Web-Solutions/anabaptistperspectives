# Stage 1 content schema: draft for sign-off

Status: **draft 1**, 2026-12-10. For review by Josh; sign-off by Jaran and Marlin.

This replaces today's `posts` table, which stores each item as one untyped JSON blob, with real tables. Filters, URLs, the phone line, RSS, field approvals and Origins all query these columns directly.

## Design decisions (please confirm)

1. **The typed tables hold the published state.** Public pages read only these tables.
2. **Drafts sit beside the published version.** Editing a published item creates a draft in `item_drafts` (same fields, validated the same way). The live page doesn't change until someone publishes the draft. This keeps how the current Studio works: save, preview, publish.
3. **Every save keeps a revision.** It stores a full snapshot of the item, including its people, terms and attachments. Restoring creates a new draft. It never publishes.
4. **Every old URL is stored.** `items.path` is the canonical URL. Every other old URL goes in `redirects`. Launch is blocked until every one of the 931 crawled URLs returns 200 or a redirect.
5. **Origins lives in the same database from day one.** Origins episodes are ordinary items tagged `origins`. Locations, gallery, reading list and timeline get their own small tables.

## Tables

### `items`: every piece of media content

| Column | Notes |
|---|---|
| `id` | Internal ID |
| `type` | `episode`, `partner_episode` (deprecated but labelled), `series_lecture`, `other_series`, `essay`, `clip`, `origins_episode` |
| `code` | Unique, e.g. `348`, `P115`, `DS01`. Drives numbering, sorting and the phone line |
| `code_prefix`, `code_number` | Derived from `code` (`DS` + `1`) so "DS9" sorts before "DS10" |
| `slug`, `path` | `path` is the canonical URL and is unique (e.g. `/episodes/…/`) |
| `title`, `short_title`, `blurb` | Blurb is the 1–2 sentence card text |
| `description_html` | Full description (sanitized) |
| `body_html` | Essay body, or the readable summary of the audio |
| `cover_media_id`, `cover_alt` | |
| `youtube_url` | |
| `captivate_episode_id`, `audio_embed_url`, `mp3_url` | Captivate embed and MP3 download |
| `narration_audio_url` | Essay narration |
| `series_id`, `series_position` | Ordered grouping |
| `parent_item_id` | Clip → the episode it came from, etc. |
| `publish_at`, `revised_at` | `publish_at` in the future = scheduled |
| `status` | `draft`, `scheduled`, `published`, `unpublished` |
| `runtime_seconds`, `date_range_label` | Used by Origins, available to everyone |
| `phone_line` | Yes/no: include in the listen-by-phone list |
| `seo_title`, `seo_description`, `share_media_id` | Editable titles, descriptions and share image |
| `wp_id`, `wp_type` | Source record, so re-imports update instead of duplicating |
| `version`, `created_at`, `updated_at` | `version` blocks conflicting saves (as today) |

### `people`: staff, board, hosts, guests, authors, narrators

`id`, `slug`, `path` (keeps `/people/<slug>/`), `name`, `sort_name`, `photo_media_id`, `bio_html`, `role_category` (staff, board, contributor, guest…), `role_title`, `email`, `phone`, `website`, `show_on_about` (yes/no), `sort_order`, `wp_user_id`.

### `item_people`: who did what on an item

`item_id`, `person_id`, `role` (`host`, `guest`, `author`, `narrator`, `contributor`), `position`. One person can have several roles across items. One item can have several of each role.

### `series`

`id`, `slug`, `path`, `title`, `description_html`, `cover_media_id`, `kind` (podcast series, lecture series), `sort` (by position or by date), `wp_term_id`.

### `terms` and `item_terms`: tags, categories, seasons, Origins tags

`terms`: `id`, `taxonomy` (`tag`, `category`, `season`, `collection`), `slug`, `name`, `description`, `merged_into_id`, `wp_term_id`.
`item_terms`: `item_id`, `term_id`.

Merged duplicates keep a row with `merged_into_id` set, so their old URL redirects automatically.

### `attachments`: PDFs, downloads and resource links

`id`, `item_id`, `kind` (`pdf`, `download`, `link`), `media_id` or `url`, `label`, `embeddable` (yes/no), `position`.

### `media`: extends today's table

Adds `alt`, `width`, `height`, `credit`. Files stay in R2.

### `transcripts`: slot for the April AI search

`item_id`, `source` (staff, auto), `text`, `segments_json` (timestamps), `updated_at`. AP transcribes the back catalog. Search returns quotes with links and never writes a summary.

### `field_approvals`

`item_id`, `field`, `approved_by`, `approved_at`, `value_hash`. Changing a field's value clears its approval. Publishing is blocked until every required field is approved.

### `redirects`

`from_path` (unique), `match` (`exact` or `regex`), `to_path`, `code` (301, 302 or 410), `reason`, `needs_review`, `hits`, `created_at`.

- Exact rules are checked first. Regex rules (`from_path` is an anchored pattern, `to_path` can use `$1`) are checked only when no exact rule matches. `worker/redirects.js` does the lookup and `src/server.ts` calls it only when no page exists at the URL, so live pages always win. An exact rule matches with or without the trailing slash, percent-encoded or not, and in any letter case. Query strings carry over. Local targets can never send a visitor off the site. Each hit adds to `hits`. Until the v2 tables are loaded, the lookup finds no table and the site returns its normal 404.
- Rank Math's 388 active rules (394 source URLs) are carried over as 372 exact rules and 9 pattern rules (for example `/episode/<slug>` → `/episodes/<slug>/`, `/user/<name>` → `/people/<name>/`). Each target is the page the old URL lands on today, so WordPress slug guessing is no longer needed.
- 152 Rank Math rules already 404 on the live site because their targets were renamed. 117 were matched to the right page by slug words, and 35 go to a section hub. All are flagged `needs_review` and listed in `review.md` section 10 with their hit counts.
- Chains are collapsed (A → B → C becomes A → C) and loops are removed. Every exact rule points at a page that exists in the new site.

### `archived_pages`

Every published WordPress page and all 13 supporters updates, kept as published (`html`, dates, WordPress ID) with a `disposition`: `rebuilt` (a static page in the new site), `retired` or `junk`. `now_at` is where the old URL goes. Not served publicly. It lets a rebuilt page be checked against its original, and keeps the content once WordPress is shut down.

### `item_drafts` and `item_revisions`

Draft and history snapshots of the whole item as JSON, including its people, terms and attachments. Replaces today's `posts.payload` / `post_revisions`.

### Origins tables

- `origins_locations`: `slug`, `name`, `lat`, `lng`, `region`, `story_html`, `cover_media_id`, `sort_order`
- `origins_location_items`: location ↔ episode links (chapter videos)
- `origins_gallery`: `media_id`, `caption`, `location_id`, `item_id`, `sort_order`
- `origins_reading_list`: `title`, `author`, `url`, `note`, `sort_order`
- `origins_timeline`: `date_label`, `sort_date`, `title`, `description`, `location_id`, `item_id`

These replace the hardcoded `src/data/origins.ts`. The separate Origins site will later read from the same database, filtered by the `origins` tag.

### `comments`: schema only until April

`item_id`, `name`, `email`, `body`, `status` (`pending`, `approved`, `spam`), `ip_hash`, `created_at`, `approved_by`.

## Where each field comes from in WordPress

Checked against the public WordPress API on 2026-12-10.

| New field | WordPress source | Public? |
|---|---|---|
| `items` (episodes) | `episode` post type, 517 records | Yes |
| `items` (essays) | `post` post type, 103 records | Yes |
| `code` | episode ACF `id` (e.g. `348`) | Yes |
| host / guests | episode ACF `host`, `guest` (WordPress **user** IDs) | IDs only |
| author / narrator | essay ACF `author`, `narrator` (user IDs) | IDs only |
| `description_html` | episode ACF `description` | Yes |
| `body_html` | post `content` | Yes |
| `youtube_url` | episode ACF `youtube.url` | Yes |
| partner flag | episode ACF `premium`, series "Partner Content" (112 items) | Yes |
| `narration_audio_url` | essay ACF `audio` | Yes |
| resource links | essay ACF `collection-resource` (repeater) | Yes |
| Captivate audio / MP3 | `captivate_podcast` records (797), via ACF `captivate_episode` | **Audio URLs not public** |
| `series` | `series` taxonomy, 33 terms | Yes |
| tags / categories / seasons | 185 tags, 15 categories, 5 seasons | Yes |
| **people** (names, bios, photos, emails) | WordPress users | **No. The users endpoint is blocked publicly** |
| SEO titles and descriptions | Rank Math, read from each public page's `<head>` | Yes. 573 items have a meta description. No item has a custom title; all use `<title> - Anabaptist Perspectives` |
| Existing redirects | Rank Math redirections (wp-admin) | Exported to `migration/admin/rankmath-redirects.json` |
| Drafts, scheduled and private items | any post type | **Needs login** |
| Media library details | `media`, 1,143 files | Yes |

### Duplicates found so far (to merge, with redirects)

- Categories: "Study & Education" / "Study and Education"; "Testimony & Life Experience" / "Testimony and Life Experience"; "Uncategorized" (retire).
- Series: "Doubt, Faith and Apologetics" / "Doubt, Faith, and Apologetics".
- "Partner Content" is a series today. In the new site it becomes the `partner_episode` type instead.
- Junk pages from the crawl (e.g. `/about-backup/`, `/4272-2/`) redirect or return 410.

The full tag list still needs a duplicate review once the import runs.

## Open questions for AP

1. Is "other series" a content type, or should it be a series on an ordinary episode? The proposal lists it as a type.
2. Should the `scripture` taxonomy (exists but empty) be dropped or kept for future use?
3. Do any people need contact details shown publicly, or are emails internal only?
4. Which fields are **required to publish**, per content type?
5. Should clips get their own URLs (`/clips/…`), or live only on their parent episode?

## Running the migration (test build)

The schema lives in `db/v2/schema.sql`, separate from `drizzle/`, so the live site can't apply it before sign-off. Every step is read-only against WordPress and Captivate, and can be re-run until switchover.

1. `node scripts/wp-import/fetch-public.mjs` pulls the public WordPress API and both Captivate feeds into `migration/snapshot/`.
2. Login-only data goes in `migration/admin/`: `ap-wp-admin-export.json` (people and unpublished items) and `ap-wp-essay-authors.json`. These were exported from a signed-in WordPress admin session. So was `rankmath-redirects.json` (Rank Math > Redirections, all 4 pages; the one rule whose source has a query string, with 0 hits, was left out).
   - `node scripts/wp-import/fetch-seo.mjs` reads the title, description, robots, canonical and share image from every sitemap URL into `migration/snapshot/seo.json`.
   - `node scripts/wp-import/fetch-redirect-finals.mjs` follows each Rank Math source on the live site and records where it lands, in `migration/snapshot/redirect-finals.json`.
3. `node scripts/wp-import/transform.mjs` builds `migration/out/ap-v2.sqlite` and writes `migration/out/review.md`, the list of decisions for Anabaptist Perspectives.
   - `node scripts/wp-import/fetch-media.mjs` downloads the whole media library and every file linked inline from content into `migration/media/` (about 1,560 files). It never downloads CSV files: the library holds donation imports and subscriber lists.
   - The transform gives each copied file an `r2_key` and rewrites old file URLs in every text column to `/media/<id>`. `media.url` keeps the original address.
4. `node scripts/wp-import/export-d1-sql.mjs` writes `migration/out/load.sql` for Cloudflare D1. To test it locally:
   `npx wrangler d1 execute DB --local --config wrangler.preview.jsonc --persist-to .wrangler/v2-test --file migration/out/load.sql`
5. `node scripts/wp-import/upload-media.mjs` puts the files into R2 under their `r2_key`. It targets the local bucket by default; `--remote --bucket <name>` is a switchover step. Today's `/media/` route only serves Studio uploads (UUID ids checked against `posts`). Serving `med_…` ids from `media.r2_key` is part of moving the site onto these tables.

`migration/` is git-ignored: it holds people's email addresses and unpublished drafts.
