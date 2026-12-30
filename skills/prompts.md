# Table prompts

A Table Prompt is Markdown in the table's `prompts/` directory: `prompts/<name>.md`, or `prompts/<name>/README.md` when the prompt has supporting files, which sit beside it in that folder and are not prompts. Each prompt starts with `description` front matter saying when to use it. State the condition that starts the procedure, the CLI commands to inspect the record, the approval or human step, and the exact `yml-db update` command that records the result. Prompts must not edit YAML directly or encode rules that belong in table scripts.
