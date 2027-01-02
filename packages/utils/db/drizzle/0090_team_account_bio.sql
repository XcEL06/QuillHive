-- The seeded platform account bio used internal role wording. Show
-- plain team wording on the profile instead. Exact-match only, so a
-- bio the owner edited themselves is never overwritten.
UPDATE "users" SET "bio" = 'QuillHive team account.' WHERE "bio" = 'Platform super-administrator.';
