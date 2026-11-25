# Changing the database

The schema lives in `lib/db/schema.ts`. It is applied with `drizzle-kit push`
and nothing else: there are no migration files, and none should be created
(see `AGENTS.md`). `drizzle-kit push` compares the schema with the database
and runs the SQL that makes them match.

## Before any change: check it against an empty database

```bash
npm run db:verify
```

This applies the schema to a brand-new, empty Postgres (PGlite, in a
temporary folder) with `drizzle-kit push`, then checks the rules the app relies
on: every table exists, deleting a chat or a bot removes what belongs to it,
a chat can't have two unfinished replies, a user has one usage row a month, and
memory paths are unique per bot. It needs no network and can't touch a real
database. `npm test` runs the same check (`test/schema.test.ts`).

## Development

Edit `lib/db/schema.ts`, then:

```bash
npm run db:push
```

This pushes to the database in `.env.local` (`DATABASE_URL_UNPOOLED`, the
direct connection: schema changes must not go through the pooler). Development
data is worthless: if push wants to drop or recreate something, let it
(`npx drizzle-kit push --force`).

## Production

Once real people use the app, its data is not worthless any more, and the
"prefer data loss" rule in `AGENTS.md` stops applying to the production
database. The tool stays the same (`drizzle-kit push` only); what changes is
how carefully it is run.

1. **Make the change additive when you can.** Add columns as nullable or with
   a default. To remove or rename a column, first ship code that no longer uses
   it, then remove it in a later push. A rename is seen by push as "drop the
   old column, add a new one", which loses the data in it.
2. **Make a restore point.** In the Neon console, open the project, go to
   Branches, and create a branch from the production branch (for example
   `before-<change>`). Neon's history (restore) window also lets you go back
   to any moment within it; check how long yours is on your plan.
3. **Try it on a fresh copy of production.** Create a second branch from
   production (for example `schema-check`), copy its **direct** connection
   string (Connect > uncheck "Connection pooling"), then from the project
   folder:

   ```bash
   DATABASE_URL_UNPOOLED="<schema-check direct url>" npx drizzle-kit push --verbose --strict
   ```

   `--verbose` prints every SQL statement; `--strict` asks before running each
   one. Read them. Anything that drops, truncates or recreates is a warning
   sign (see below). Run `npm test` and click through the app against the
   branch if the change is large. With the Neon CLI the same steps are
   `npx neonctl branches create --name schema-check --parent <production
   branch>` and `npx neonctl connection-string schema-check`.
4. **Push to production** the same way, with the production branch's direct
   connection string:

   ```bash
   DATABASE_URL_UNPOOLED="<production direct url>" npx drizzle-kit push --verbose --strict
   ```

5. **Deploy the app** (after the push for additive changes; before it when the
   push removes something the old code still uses).
6. **Delete the `schema-check` branch.** Keep the restore point until you are
   sure.

`drizzle.config.ts` loads `.env.local`, but a variable that is already set
(as above, on the command line) wins, so the command line decides which
database is changed. Never put a production connection string in a file in
the repository.

## What `--force` destroys

Without `--force`, `drizzle-kit push` stops and asks before any statement that
can lose data. `--force` says yes to all of them without asking. On a database
with real data that means:

- **A dropped table:** every row in it.
- **A dropped column, or a renamed one** (a rename is a drop plus an add): all
  the data in that column.
- **A column whose type changes in a way Postgres can't convert:** push may
  drop and re-add the column, losing its data.
- **A new unique index, unique constraint or primary key on data that has
  duplicates, or a new `NOT NULL` column without a default on a table that has
  rows:** push offers to **truncate the table** so the constraint can be added.
  With `--force`, every row in that table is deleted. drizzle-kit's truncate
  has no `CASCADE`, so for a table that others point at (`chats`, `bots`)
  Postgres refuses it, and the push stops part-way, possibly after earlier
  statements have already run. That is one more reason to try every change on
  a branch first.

**Never use `--force` against production.** Use it only on development
branches and throwaway checks (like `npm run db:verify`, which starts empty).
