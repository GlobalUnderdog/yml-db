# Table layout

A table folder contains `_schema.ts`, a `db/` directory with one `<id>.yml` record per file, optional `README.md`, `scripts/`, and `prompts/`. The schema must default-export `defineTable(import.meta.url, name, schema)`, where `name` is a unique kebab-case Table name such as `books`.

`yml-db.config.yml` lists every table's name and `_schema.ts` file. `_schema.ts` is the source of truth: `yml-db check --fix` rewrites the config to match.

Records are changed through the CLI so every write is validated.
