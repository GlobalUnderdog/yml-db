#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Command, Option } from "commander";
import { parse, stringify } from "yaml";
import { checkTable, configProblems, findSchemas, loadTable, readConfig, tableName, writeConfig, } from "./index.js";
const parseInput = (text) => {
    const value = parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value))
        throw new Error("patch must be a non-null object");
    return value;
};
const printError = (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
};
/** Appends the command that resolves a missing or existing record. */
const withHint = (error, hint) => {
    const message = error instanceof Error ? error.message : String(error);
    return new Error(`${message}${hint(message)}`);
};
const notFoundHint = (table) => (message) => message.endsWith("record not found") ? `; run yml-db list ${table}` : "";
const examples = (...lines) => `\nExamples:\n${lines.map((line) => `  $ ${line}`).join("\n")}\n`;
const TABLE_ARG = "a Table name from the config, such as books, or a path to a table folder or its _schema.ts (anything containing / or . is a path)";
const SOURCE_HELP = "\nThe patch is one YAML object, given inline, with --from, or with --stdin.\n";
/** Exits 2 on usage errors (unknown option, bad argument), 1 on failures. */
class YmlDbCommand extends Command {
    createCommand(name) {
        return new YmlDbCommand(name);
    }
    error(message, options) {
        return super.error(message, { ...options, exitCode: 2 });
    }
}
export function buildProgram() {
    const program = new YmlDbCommand("yml-db")
        .description("Validate and edit typed YAML tables: one _schema.ts and one <id>.yml file per record. With no command, runs `check`.")
        .option("--config <file>", "config file", "yml-db.config.yml")
        .version(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version, "-v, --version")
        .allowExcessArguments(false)
        .showHelpAfterError()
        .addHelpText("after", "\nRun `yml-db <command> --help` for a command's arguments and examples.\n");
    const configPath = () => resolve(program.opts().config);
    /** A `<table>` argument: a kebab-case name from the config, or a path. */
    const tableFor = async (arg) => {
        if (tableName.test(arg)) {
            const entry = readConfig(configPath()).find((e) => e.name === arg);
            if (!entry)
                throw new Error(`${arg}: unknown table; run yml-db check --fix`);
            const table = await loadTable(entry.file);
            if (table.name !== arg)
                throw new Error(`${arg}: ${entry.file} is named ${table.name}; run yml-db check --fix`);
            return table;
        }
        const path = resolve(arg);
        return loadTable(existsSync(path) && statSync(path).isDirectory()
            ? join(path, "_schema.ts")
            : path);
    };
    /** With no tables, walks the config's folder and checks the config too. */
    const runCheck = async (args, opts) => {
        const problems = [];
        const tables = [];
        if (args.length) {
            if (opts.fix || opts.includeHidden)
                throw new Error("--fix and --include-hidden work only without table arguments");
            for (const arg of args)
                tables.push(await tableFor(arg));
        }
        else {
            const config = configPath();
            let entries;
            try {
                entries = readConfig(config);
            }
            catch (e) {
                if (!opts.fix)
                    problems.push(`${e instanceof Error ? e.message : String(e)}\nrun yml-db check --fix`);
            }
            const files = new Set(findSchemas(dirname(config), opts));
            for (const entry of entries ?? [])
                if (existsSync(entry.file))
                    files.add(entry.file);
            const found = [];
            let loadFailed = false;
            for (const file of [...files].sort()) {
                try {
                    const table = await loadTable(file);
                    const other = found.find((f) => f.name === table.name);
                    if (other)
                        throw new Error(`${file}: table name ${table.name} is also used by ${other.file}`);
                    tables.push(table);
                    found.push({ name: table.name, file });
                }
                catch (e) {
                    loadFailed = true;
                    problems.push(e instanceof Error ? e.message : String(e));
                }
            }
            if (opts.fix) {
                if (loadFailed)
                    problems.push(`${config}: not updated; fix the errors above first`);
                else if (configProblems(config, entries ?? [], found).length ||
                    !entries) {
                    writeConfig(config, found);
                    console.log(`updated ${relative(process.cwd(), config)}`);
                }
            }
            else if (entries) {
                const stale = configProblems(config, entries, found);
                if (stale.length)
                    problems.push(...stale, "run yml-db check --fix");
            }
        }
        let count = 0;
        for (const table of tables) {
            const r = checkTable(table);
            count += r.checked;
            problems.push(...r.problems);
        }
        if (problems.length) {
            console.error(problems.join("\n"));
            process.exitCode = 1;
        }
        else
            console.log(`${count} files in ${tables.length} table(s) match their schemas`);
    };
    program.action(async () => {
        // The root action would otherwise take a mistyped command as an argument.
        if (program.args.length)
            program.unknownCommand();
        try {
            await runCheck([], {});
        }
        catch (e) {
            printError(e);
        }
    });
    program
        .command("check")
        .summary("validate records and the config (the default command)")
        .description("Validate every record against its table's schema. With no tables, also find every _schema.ts under the config's folder and report differences from the config. Prints a count on success; lists each problem and exits 1 otherwise.")
        .argument("[table...]", `tables to check: ${TABLE_ARG}`)
        .option("--fix", "rewrite the config to match the _schema.ts files found (only without tables)")
        .option("--include-hidden", "also search folders starting with a dot (only without tables)")
        .addHelpText("after", examples("yml-db check", "yml-db check --fix", "yml-db check books"))
        .action(async (args = [], opts) => {
        try {
            await runCheck(args, opts);
        }
        catch (e) {
            printError(e);
        }
    });
    program
        .command("list")
        .summary("print a table's records")
        .description("Print every record in a table, optionally filtered by one field and narrowed to some fields. Reads only; prints nothing to change.")
        .argument("<table>", TABLE_ARG)
        .option("--where <field=value>", "keep records whose field, as a string, equals value (the value may contain =)")
        .option("--fields <a,b,...>", "comma-separated fields to print; `id` is the Record ID")
        .addOption(new Option("--format <format>", "table for people; json or jsonl for scripts and agents")
        .choices(["table", "yaml", "json", "jsonl"])
        .default("table"))
        .addHelpText("after", examples("yml-db list books --fields id,status", "yml-db list books --where status=reading --format json"))
        .action(async (dir, opts) => {
        try {
            const table = await tableFor(dir);
            let rows = [...table];
            if (opts.where) {
                const separator = opts.where.indexOf("=");
                if (separator < 0)
                    throw new Error("--where must be key=value");
                const key = opts.where.slice(0, separator);
                const value = opts.where.slice(separator + 1);
                rows = rows.filter((r) => String(r.record[key]) === value);
            }
            if (opts.fields) {
                const fields = opts.fields.split(",");
                rows = rows.map((r) => ({
                    ...r,
                    record: Object.fromEntries(fields.map((f) => [
                        f,
                        f === "id" ? r.id : r.record[f],
                    ])),
                }));
            }
            if (opts.format === "yaml")
                console.log(rows.length
                    ? rows.map((r) => stringify(r.record)).join("---\n")
                    : "[]");
            else if (opts.format === "json")
                console.log(JSON.stringify(rows.map((r) => r.record), null, 2));
            else if (opts.format === "jsonl")
                rows.forEach((r) => {
                    console.log(JSON.stringify(r.record));
                });
            else if (!rows.length)
                console.log(`0 records in ${table.name}${opts.where ? ` match ${opts.where}` : ""}`);
            else {
                const tableRows = rows.map((r) => {
                    const fields = Object.fromEntries(Object.entries(r.record).map(([key, value]) => [
                        key,
                        value !== null && typeof value === "object"
                            ? JSON.stringify(value)
                            : value,
                    ]));
                    return { ...fields, id: r.id };
                });
                console.table(tableRows);
            }
        }
        catch (e) {
            printError(e);
        }
    });
    program
        .command("get")
        .summary("print one record")
        .description("Print one record by its Record ID. Reads only.")
        .argument("<table>", TABLE_ARG)
        .argument("<id>", "the Record ID: the record's file name without .yml")
        .addOption(new Option("--format <format>", "yaml for people; json for scripts and agents")
        .choices(["yaml", "json"])
        .default("yaml"))
        .addHelpText("after", examples("yml-db get books dune", "yml-db get books dune --format json"))
        .action(async (dir, id, opts) => {
        try {
            const table = await tableFor(dir);
            const record = table.get(id);
            if (record === undefined)
                throw new Error(`${id}: record not found${notFoundHint(table.name)("record not found")}`);
            console.log(opts.format === "json"
                ? JSON.stringify(record, null, 2)
                : stringify(record));
        }
        catch (e) {
            printError(e);
        }
    });
    const sourceOptions = (command) => command
        .argument("<table>", TABLE_ARG)
        .argument("<id>", "the Record ID: the record's file name without .yml")
        .argument("[inline]", "the patch as inline YAML, such as '{status: reading}'")
        .option("--from <file>", "read the patch from a YAML file")
        .option("--stdin", "read the patch from stdin");
    const readSource = (inline, opts) => {
        const sources = [
            inline,
            opts.from,
            opts.stdin ? "stdin" : undefined,
        ].filter((x) => x !== undefined);
        if (sources.length !== 1)
            throw new Error("provide exactly one patch source: inline YAML, --from <file>, or --stdin");
        if (opts.from === "")
            throw new Error("--from requires a file name");
        return parseInput(inline ??
            (opts.from !== undefined
                ? readFileSync(opts.from, "utf8")
                : readFileSync(0, "utf8")));
    };
    sourceOptions(program
        .command("create")
        .summary("add a record")
        .description("Validate a new record against the schema and write it to db/<id>.yml. Fails if the Record ID exists."))
        .addHelpText("after", SOURCE_HELP +
        examples("yml-db create books dune '{title: Dune, status: unread}'", "yml-db create books dune --from dune.yml"))
        .action(async (dir, id, inline, opts) => {
        try {
            const table = await tableFor(dir);
            try {
                table.create(id, readSource(inline, opts));
            }
            catch (e) {
                throw withHint(e, (message) => message.endsWith("record already exists")
                    ? `; run yml-db update ${table.name} ${id} to change it`
                    : "");
            }
            console.log(`created ${table.name}/${id}`);
        }
        catch (e) {
            printError(e);
        }
    });
    sourceOptions(program
        .command("update")
        .summary("change fields of a record")
        .description("Merge a patch into a record, validate it, and write it. The patch replaces whole top-level values; `null` is stored as a value, and only --unset removes a field."))
        .option("--unset <key>", "top-level field to remove; repeat for several", (v, prev = []) => [...prev, v])
        .addHelpText("after", SOURCE_HELP +
        examples("yml-db update books dune '{status: reading}'", "yml-db update books dune --unset rating"))
        .action(async (dir, id, inline, opts) => {
        try {
            const table = await tableFor(dir);
            const unset = opts.unset ?? [];
            const hasSource = inline !== undefined || opts.from !== undefined || opts.stdin;
            const value = hasSource ? readSource(inline, opts) : {};
            if (!hasSource && !unset.length)
                throw new Error("provide a patch (inline YAML, --from <file>, or --stdin) or --unset <key>");
            try {
                table.update(id, value, unset);
            }
            catch (e) {
                throw withHint(e, notFoundHint(table.name));
            }
            const changed = [
                ...Object.keys(value),
                ...unset.map((key) => `-${key}`),
            ];
            console.log(`updated ${table.name}/${id}${changed.length ? `: ${changed.join(", ")}` : ""}`);
        }
        catch (e) {
            printError(e);
        }
    });
    program
        .command("delete")
        .summary("remove a record")
        .description("Delete a record's db/<id>.yml file.")
        .argument("<table>", TABLE_ARG)
        .argument("<id>", "the Record ID to delete")
        .addHelpText("after", examples("yml-db delete books dune"))
        .action(async (dir, id) => {
        try {
            const table = await tableFor(dir);
            try {
                table.delete(id);
            }
            catch (e) {
                throw withHint(e, notFoundHint(table.name));
            }
            console.log(`deleted ${table.name}/${id}`);
        }
        catch (e) {
            printError(e);
        }
    });
    program
        .command("mv")
        .summary("rename a record")
        .description("Change a record's Record ID by renaming its file. Fails if <to> exists.")
        .argument("<table>", TABLE_ARG)
        .argument("<from>", "the current Record ID")
        .argument("<to>", "the new Record ID")
        .addHelpText("after", examples("yml-db mv books old-id new-id"))
        .action(async (dir, from, to) => {
        try {
            const table = await tableFor(dir);
            try {
                table.rename(from, to);
            }
            catch (e) {
                throw withHint(e, notFoundHint(table.name));
            }
            console.log(`moved ${table.name}/${from} to ${table.name}/${to}`);
        }
        catch (e) {
            printError(e);
        }
    });
    program
        .command("skills")
        .summary("print the guides for agents")
        .description("Print the bundled agent guides: table layout, commands, and prompts. With a name, print only that guide.")
        .argument("[name]", "a guide name, such as commands or layout")
        .addHelpText("after", examples("yml-db skills", "yml-db skills layout"))
        .action((name) => {
        try {
            const root = new URL("../skills/", import.meta.url);
            const files = readdirSync(root)
                .filter((file) => file.endsWith(".md"))
                .sort();
            if (name) {
                const file = `${name}.md`;
                if (!/^[A-Za-z0-9_-]+$/.test(name) || !files.includes(file))
                    throw new Error(`unknown skill: ${name}; choose one of ${files.map((f) => f.replace(/\.md$/, "")).join(", ")}`);
                console.log(readFileSync(new URL(file, root), "utf8"));
            }
            else
                for (const file of files)
                    console.log(readFileSync(new URL(file, root), "utf8"));
        }
        catch (e) {
            printError(e);
        }
    });
    // Subcommands copied `false` above; the root re-allows operands so its
    // action can report a mistyped command by name.
    program.allowExcessArguments(true);
    return program;
}
// Compare real paths: package managers run the bin through a symlink.
if (process.argv[1] &&
    import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
    await buildProgram().parseAsync(process.argv);
