# yml-db

Typed data tables stored as plain YAML files: one Zod schema per table, one `.yml` file per record. Every read and write is checked against the schema, so the files stay valid and easy to review in a diff.

## Install

yml-db installs from GitHub, not npm. Add a release tag and Zod 4 to your project:

```sh
pnpm add -D github:GlobalUnderdog/yml-db#v0.1.0 zod
npm install -D github:GlobalUnderdog/yml-db#v0.1.0 zod
```

It needs Node 20 or later. Your `_schema.ts` files need no build step.

## How it works

A **Table** is a folder:

```
books/
  _schema.ts      # default-exports defineTable(import.meta.url, "books", schema)
  db/
    <id>.yml      # one record per file; the filename is the record ID
  README.md       # optional: what the fields mean
  prompts/        # optional: Table Prompts (agent procedures)
```

```ts
import { defineTable } from "yml-db";
import { z } from "zod";

export default defineTable(
	import.meta.url,
	"books",
	z.strictObject({
		title: z.string(),
		status: z.enum(["unread", "reading", "done"]),
	}),
	{ check: (rows) => [] }, // optional cross-record rules; return problem strings
);
```

- **Reads** parse each `db/*.yml` file and validate it with the schema.
- **Writes** validate first, then write to a temp file and rename it into place. `update` edits the existing YAML document, so comments and key order survive.
- **`yml-db.config.yml`** at the repo root lists every Table's name and `_schema.ts` path. The `_schema.ts` files are the source of truth; `yml-db check --fix` rewrites the config to match.
- **Discovery** walks the filesystem for `_schema.ts` files (skipping `node_modules` and dot folders). It does not use git.

## CLI

```sh
yml-db                    # same as `yml-db check`
yml-db check [--fix]      # validate all records, prompts, and the config
yml-db list <table>
yml-db get <table> <id>
yml-db create <table> <id> '<yaml>'
yml-db update <table> <id> '<yaml>' [--unset field]
yml-db delete <table> <id>
yml-db mv <table> <from> <to>
yml-db skills             # print the agent guides in skills/
```

`<table>` is a Table name from the config or a path to a Table folder. Run `yml-db <command> --help` for details. Usage errors exit 2; failed operations exit 1.

## Library

The package also exports `loadTable`, `checkTable`, `findSchemas`, `listPrompts`, and `tableFrom` (an in-memory Table for tests). Each Table has `list`, `get`, `create`, `update`, `delete`, `rename`, and `validate`.

## Agent guides

`skills/` holds short Markdown guides for agents: [layout](skills/layout.md), [commands](skills/commands.md), and [Table Prompts](skills/prompts.md).

## Develop

```sh
pnpm install
pnpm dev --help       # runs src/cli.ts (Node 22.18 or later)
pnpm lint && pnpm typecheck && pnpm test
```

To release, bump `version` in `package.json` and push `main`. CI builds the package, commits it to the `release` branch, tags it, and installs the tag into a new project to check it. See [ts-cli-release-branch](https://github.com/tianhuil/ts-cli-release-branch).

## License

MIT
