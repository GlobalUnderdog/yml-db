# Commands

Run `yml-db --help` for the commands and `yml-db <command> --help` for each one's arguments and examples.

- With no table, `check` also finds every `_schema.ts` and compares them to `yml-db.config.yml`. Run `check --fix` after adding, renaming, or removing a table.
- Read prompt files directly from the table's `prompts/` directory; no command lists them.
- Patches replace whole top-level values. `null` is stored as a value, and only `--unset` deletes a field.
- Usage errors exit 2, failed operations exit 1, and each error ends with the command that fixes it.
