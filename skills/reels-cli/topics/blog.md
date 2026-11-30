# Naver blog

Publish a saved manuscript through a Herdr task, keep blog reference folders, record comments left on other blogs, and convert videos to GIF motion clips.

Tools: `reels tools --group blog`. Neighbor outreach (the outreach records and the scheduled run) has its own guide: `reels help agent blog-outreach`.

## Publishing

With explicit authorization for the selected post, `reels publish-blog --project-id <card> --mode now` opens a Herdr task for the card's saved manuscript. For a booking, use `--mode scheduled --scheduled-at <YYYY-MM-DDTHH:MM:SS+09:00>`. Herdr delegates the Naver browser steps to Aside. The command returns the Herdr terminal and space; check that task for the verified outcome before recording anything. An already overdue booking is checked for publication, and an unavailable time is left for review in Herdr. Afterwards record the result with `set-publication` (see `reels help agent content`): `draft` for a saved draft, `scheduled` for a booking, `published` only for a confirmed live post.

## Comment records

`list-blog-comments` lists comments recorded for other bloggers' posts, newest first, with the blogger's reciprocity promise and a status (`draft`, `posted`, `reciprocated`, `no_reply`, …). `create-blog-comment` records a new one (status `draft` by default). `update-blog-comment` and `remove-blog-comment` take that comment's `updatedAt` as `--expected-updated-at`. These are records: writing one never posts anything to Naver.

## References

`extract-blog-reference` extracts a Naver post into a local reference folder (block order, styles, images). `list-blog-references` lists registered folders, `link-blog-reference` registers a moved folder again, `unlink-blog-reference --id <id>` removes one from the list.

## GIF motion clips

`convert-gif` turns a video file into a silent, looping GIF for a blog motion clip. Read `reels tools convert-gif` for the size and length limits.
