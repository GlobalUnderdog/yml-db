import { spawnSync } from "node:child_process";
import type { EventEmitter } from "node:events";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProgram } from "./cli.ts";
import { checkTable, listPrompts, loadTable, readConfig } from "./index.ts";

const zodPath = resolve("node_modules/zod/index.js");
const tableSchema = (name = "test") =>
	`import { z } from "${zodPath}"; import { defineTable } from "${resolve("src/index.ts")}"; export default defineTable(import.meta.url, "${name}", z.object({name: z.string(), optional: z.string().optional(), nested: z.object({a: z.number()}).optional()}));`;
const tempTable = (parent?: string, name = "test") => {
	const dir = parent
		? join(parent, name)
		: mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "yml-db-cli-"));
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "_schema.ts"), tableSchema(name));
	return dir;
};
const tempRoot = () =>
	mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "yml-db-root-"));
const run = async (...args: string[]) => {
	process.exitCode = 0;
	try {
		await buildProgram().parseAsync(["node", "yml-db", ...args]);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
	const code = process.exitCode;
	process.exitCode = 0;
	return code;
};

afterEach(() => vi.restoreAllMocks());

describe("table discovery and validation", () => {
	it("checks only the design-conforming db table", async () => {
		const db = tempTable();
		mkdirSync(join(db, "db"));
		writeFileSync(join(db, "db", "one.yml"), "name: one\n");
		expect(
			checkTable(await loadTable(join(db, "_schema.ts"))).problems,
		).toEqual([]);
		const output = vi.spyOn(console, "table").mockImplementation(() => {});
		expect(await run("list", db)).toBe(0);
		expect(output.mock.calls[0]?.[0]).toEqual([{ id: "one", name: "one" }]);
		output.mockRestore();
		const flat = tempTable();
		writeFileSync(join(flat, "one.yml"), "name: one\n");
		writeFileSync(join(flat, "one.json"), '{"name": "one"}\n');
		const result = checkTable(await loadTable(join(flat, "_schema.ts")));
		expect(result.checked).toBe(0);
		expect(result.problems).toEqual([`${flat}: no db directory`]);
	});

	it("reads a prompt folder's README.md and skips its supporting files", async () => {
		const dir = tempTable();
		mkdirSync(join(dir, "db"));
		mkdirSync(join(dir, "prompts", "discover"), { recursive: true });
		writeFileSync(
			join(dir, "prompts", "discover", "README.md"),
			"# Discover\n",
		);
		writeFileSync(
			join(dir, "prompts", "discover", "targets.md"),
			"# Targets\n",
		);
		expect(
			checkTable(await loadTable(join(dir, "_schema.ts"))).problems,
		).toEqual([
			`${dir}/prompts/discover/README.md: missing non-empty description front matter`,
		]);
		writeFileSync(
			join(dir, "prompts", "discover", "README.md"),
			"---\ndescription: Find targets\n---\n# Discover\n",
		);
		expect(listPrompts(dir)).toEqual([
			{ name: "discover", description: "Find targets" },
		]);
	});

	it("requires non-empty prompt descriptions when prompts exist", async () => {
		const dir = tempTable();
		mkdirSync(join(dir, "db"));
		mkdirSync(join(dir, "prompts"));
		writeFileSync(join(dir, "prompts", "missing.md"), "# Missing\n");
		expect(
			checkTable(await loadTable(join(dir, "_schema.ts"))).problems,
		).toEqual([
			`${dir}/prompts/missing.md: missing non-empty description front matter`,
		]);
		writeFileSync(
			join(dir, "prompts", "missing.md"),
			"---\ndescription: A useful prompt\n---\n# Prompt\n",
		);
		expect(
			checkTable(await loadTable(join(dir, "_schema.ts"))).problems,
		).toEqual([]);
	});

	it("writes YAML and reports attributed validation errors", async () => {
		const dir = tempTable();
		const table = (await import("./index.ts")).defineTable(
			pathToFileURL(join(dir, "_schema.ts")).href,
			"test",
			(await import("zod")).z.object({
				name: (await import("zod")).z.string(),
			}),
		);
		table.create("one", { name: "one" });
		const content = readFileSync(join(dir, "db", "one.yml"), "utf8");
		expect(content).not.toMatch(/^\{/);
		writeFileSync(join(dir, "db", "bad.yml"), "name: [");
		const problems = table.validate();
		expect(problems.join("\n")).toContain("bad.yml:");
		expect(problems.join("\n")).not.toContain("Error:");
	});
});

describe("config and CLI behavior", () => {
	it("runs through a symlink, as an installed bin does", () => {
		const dir = tempTable();
		mkdirSync(join(dir, "db"));
		writeFileSync(join(dir, "db", "one.yml"), "name: one\n");
		const bin = join(dir, "yml-db.ts");
		symlinkSync(resolve("src/cli.ts"), bin);
		const result = spawnSync("node", [bin, "check", dir], {
			encoding: "utf8",
		});
		expect(result.status).toBe(0);
		expect(result.stdout).toContain(
			"1 files in 1 table(s) match their schemas",
		);
	});

	it("check finds tables, reports a stale config, and --fix rewrites it", async () => {
		const root = tempRoot();
		const one = tempTable(root, "one");
		mkdirSync(join(one, "db"));
		writeFileSync(join(one, "db", "a.yml"), "name: a\n");
		tempTable(join(root, "node_modules"), "skipped");
		tempTable(join(root, ".hidden"), "hidden");
		const config = join(root, "yml-db.config.yml");
		writeFileSync(config, "# keep\ntables: []\n");
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await run("--config", config, "check")).toBe(1);
		expect(error.mock.calls.flat().join("\n")).toContain("missing table one");
		expect(await run("--config", config, "check", "--fix")).toBe(0);
		expect(readFileSync(config, "utf8")).toBe(
			"# keep\ntables:\n  - name: one\n    file: one/_schema.ts\n",
		);
		expect(await run("--config", config)).toBe(0);
		expect(log.mock.calls.flat().join("\n")).toContain(
			"1 files in 1 table(s) match their schemas",
		);
		expect(
			await run("--config", config, "check", "--fix", "--include-hidden"),
		).toBe(1);
		expect(error.mock.calls.flat().join("\n")).toContain("no db directory");
		expect(readConfig(config).map((e) => e.name)).toEqual(["hidden", "one"]);
	});

	it("rejects two tables with the same name and leaves the config alone", async () => {
		const root = tempRoot();
		tempTable(root, "same");
		const copy = join(root, "copy");
		mkdirSync(copy);
		writeFileSync(join(copy, "_schema.ts"), tableSchema("same"));
		const config = join(root, "yml-db.config.yml");
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await run("--config", config, "check", "--fix")).toBe(1);
		expect(error.mock.calls.flat().join("\n")).toContain(
			"table name same is also used by",
		);
		expect(() => readFileSync(config)).toThrow();
	});

	it("accepts a table name or a path wherever a table is expected", async () => {
		const root = tempRoot();
		const dir = tempTable(root, "named");
		const config = join(root, "yml-db.config.yml");
		vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await run("--config", config, "check", "--fix")).toBe(1);
		expect(
			await run("--config", config, "create", "named", "one", "{name: one}"),
		).toBe(0);
		expect(readFileSync(join(dir, "db", "one.yml"), "utf8")).toBe(
			"name: one\n",
		);
		expect(
			await run("--config", config, "get", join(dir, "_schema.ts"), "one"),
		).toBe(0);
		expect(await run("--config", config, "get", "unknown", "one")).toBe(1);
		expect(error).toHaveBeenLastCalledWith(
			"unknown: unknown table; run yml-db check --fix",
		);
	});

	it("requires _schema.ts to default-export defineTable with a kebab-case name", async () => {
		const dir = tempTable();
		writeFileSync(
			join(dir, "_schema.ts"),
			`import { z } from "${zodPath}"; export default z.object({});`,
		);
		await expect(loadTable(join(dir, "_schema.ts"))).rejects.toThrow(
			/default export must be defineTable/,
		);
		// A fresh folder: Node caches an imported file by its path.
		const badName = tempTable(undefined, "Not_Kebab");
		await expect(loadTable(join(badName, "_schema.ts"))).rejects.toThrow(
			/invalid table name: Not_Kebab/,
		);
	});

	it("rejects scalar and array update patches without changing the record", async () => {
		const dir = tempTable();
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await run("create", dir, "one", "{name: one}")).toBe(0);
		const file = join(dir, "db", "one.yml");
		const before = readFileSync(file, "utf8");
		expect(await run("update", dir, "one", "scalar")).toBe(1);
		expect(readFileSync(file, "utf8")).toBe(before);
		expect(await run("update", dir, "one", "[name]")).toBe(1);
		expect(readFileSync(file, "utf8")).toBe(before);
	});

	it("reads config and rejects missing, old-format, and duplicate config", () => {
		const dir = tempRoot();
		const config = join(dir, "config.yml");
		writeFileSync(config, "tables:\n  - name: one\n    file: one/_schema.ts\n");
		expect(readConfig(config)).toEqual([
			{ name: "one", file: join(dir, "one", "_schema.ts") },
		]);
		expect(() => readConfig(join(dir, "missing.yml"))).toThrow(/not found/);
		writeFileSync(config, "tables:\n  - one\n");
		expect(() => readConfig(config)).toThrow(config);
		writeFileSync(
			config,
			"tables:\n  - {name: one, file: a/_schema.ts}\n  - {name: one, file: b/_schema.ts}\n",
		);
		expect(() => readConfig(config)).toThrow(/duplicate table name: one/);
	});

	it("enforces exactly one create source", async () => {
		const dir = tempTable();
		const source = join(dir, "source.yml");
		writeFileSync(source, "name: one\n");
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await run("create", dir, "one")).toBe(1);
		expect(
			await run("create", dir, "one", "{name: one}", "--from", source),
		).toBe(1);
		const empty = tempTable();
		const child = spawnSync(
			"node",
			["src/cli.ts", "create", empty, "one", "--from", ""],
			{ input: "name: one\n", encoding: "utf8", timeout: 10_000 },
		);
		expect(child.status).not.toBe(0);
		expect(child.stderr).not.toContain("Cannot find module");
		expect(() => readFileSync(join(empty, "db", "one.yml"))).toThrow();
		expect(error).toHaveBeenCalled();
	}, 10_000);

	it("updates and unsets a field through the CLI", async () => {
		const dir = tempTable();
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await run("create", dir, "one", "{name: one, optional: keep}")).toBe(
			0,
		);
		expect(await run("update", dir, "one", "{}")).toBe(0);
		expect(await run("update", dir, "one", "--unset", "optional")).toBe(0);
		expect(readFileSync(join(dir, "db", "one.yml"), "utf8")).not.toContain(
			"optional",
		);
		expect(
			await run("update", dir, "one", "{name: two}", "--unset", "name"),
		).toBe(1);
		expect(error).toHaveBeenCalled();
	});
});

describe("list and get formats", () => {
	it("uses the record ID for --fields id in every list format", async () => {
		const dir = tempTable();
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const tableOutput = vi.spyOn(console, "table").mockImplementation(() => {});
		expect(await run("create", dir, "record-without-id", "{name: one}")).toBe(
			0,
		);

		expect(await run("list", dir, "--fields", "id", "--format", "table")).toBe(
			0,
		);
		expect(tableOutput).toHaveBeenLastCalledWith([{ id: "record-without-id" }]);
		expect(await run("list", dir, "--fields", "id", "--format", "yaml")).toBe(
			0,
		);
		expect(String(log.mock.calls.at(-1)?.[0])).toContain(
			"id: record-without-id",
		);
		expect(await run("list", dir, "--fields", "id", "--format", "json")).toBe(
			0,
		);
		expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual([
			{ id: "record-without-id" },
		]);
		expect(await run("list", dir, "--fields", "id", "--format", "jsonl")).toBe(
			0,
		);
		expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual({
			id: "record-without-id",
		});
	});

	it("rejects --where values without an equals sign", async () => {
		const dir = tempTable();
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await run("list", dir, "--where", "name")).toBe(1);
		expect(error).toHaveBeenCalledWith("--where must be key=value");
	});

	it("renders every list and get format, including equals in where values", async () => {
		const dir = tempTable();
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const tableOutput = vi.spyOn(console, "table").mockImplementation(() => {});
		expect(
			await run(
				"create",
				dir,
				"one",
				"{name: a=b, optional: first, nested: {a: 1}}",
			),
		).toBe(0);
		expect(
			await run("create", dir, "two", "{name: other, optional: second}"),
		).toBe(0);

		expect(
			await run(
				"list",
				dir,
				"--format",
				"table",
				"--where",
				"name=a=b",
				"--fields",
				"name,nested",
			),
		).toBe(0);
		expect(tableOutput).toHaveBeenCalledWith([
			{ id: "one", name: "a=b", nested: '{"a":1}' },
		]);
		expect(await run("list", dir, "--format", "yaml")).toBe(0);
		expect(log.mock.calls.at(-1)?.[0]).toContain("name: a=b");
		expect(await run("list", dir, "--format", "json")).toBe(0);
		expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toHaveLength(2);
		expect(await run("list", dir, "--format", "jsonl")).toBe(0);
		expect(
			log.mock.calls.slice(-2).map((call) => JSON.parse(String(call[0]))),
		).toHaveLength(2);

		expect(await run("get", dir, "one", "--format", "yaml")).toBe(0);
		expect(log.mock.calls.at(-1)?.[0]).toContain("name: a=b");
		expect(await run("get", dir, "one", "--format", "json")).toBe(0);
		expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject({
			name: "a=b",
		});

		// An empty YAML list is still valid YAML.
		expect(
			await run("list", dir, "--where", "name=missing", "--format", "yaml"),
		).toBe(0);
		expect(log.mock.calls.at(-1)?.[0]).toBe("[]");
	});

	it("rejects an invalid list format", async () => {
		const dir = tempTable();
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
			throw new Error(`exit ${code}`);
		});
		expect(await run("list", dir, "--format", "csv")).toBe(1);
		expect(error).toHaveBeenCalled();
		expect(exit).toHaveBeenCalledWith(2);
	});
});

describe("agent-facing behavior", () => {
	const usageError = async (...args: string[]) => {
		const stderr = vi
			.spyOn(process.stderr, "write")
			.mockImplementation(() => true);
		const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
			throw new Error(`exit ${code}`);
		});
		await run(...args);
		const output = stderr.mock.calls.map((c) => String(c[0])).join("");
		return { code: exit.mock.calls[0]?.[0], output };
	};

	it("summarizes every command and gives each one examples", () => {
		const program = buildProgram();
		for (const command of program.commands) {
			expect(command.summary(), command.name()).not.toBe("");
			expect(command.description(), command.name()).not.toBe("");
			const help = command.helpInformation();
			for (const option of command.options)
				expect(option.description, `${command.name()} ${option.long}`).not.toBe(
					"",
				);
			for (const argument of command.registeredArguments)
				expect(
					argument.description,
					`${command.name()} ${argument.name()}`,
				).not.toBe("");
			expect(help).toContain(command.name());
			// addHelpText("after", examples(...)) registers an afterHelp listener.
			expect(
				(command as unknown as EventEmitter).listenerCount("afterHelp"),
				command.name(),
			).toBe(1);
		}
		expect(program.helpInformation()).toContain(
			"validate records and the config",
		);
	});

	it("rejects mistyped commands, extra arguments, and unknown options with exit 2", async () => {
		const dir = tempTable();
		const typo = await usageError("lsit");
		expect(typo.code).toBe(2);
		expect(typo.output).toContain("unknown command 'lsit'");
		expect(typo.output).toContain("list");
		expect((await usageError("delete", dir, "one", "extra")).code).toBe(2);
		expect((await usageError("list", dir, "--bogus")).code).toBe(2);
	});

	it("confirms writes, states empty results, and names the fix on errors", async () => {
		const dir = tempTable();
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await run("list", dir)).toBe(0);
		expect(log.mock.calls.at(-1)?.[0]).toBe("0 records in test");
		expect(await run("create", dir, "one", "{name: one}")).toBe(0);
		expect(log.mock.calls.at(-1)?.[0]).toBe("created test/one");
		expect(
			await run("update", dir, "one", "{name: two}", "--unset", "optional"),
		).toBe(0);
		expect(log.mock.calls.at(-1)?.[0]).toBe(
			"updated test/one: name, -optional",
		);
		expect(await run("mv", dir, "one", "two")).toBe(0);
		expect(log.mock.calls.at(-1)?.[0]).toBe("moved test/one to test/two");
		expect(await run("list", dir, "--where", "name=none")).toBe(0);
		expect(log.mock.calls.at(-1)?.[0]).toBe(
			"0 records in test match name=none",
		);
		expect(await run("create", dir, "two", "{name: x}")).toBe(1);
		expect(error.mock.calls.at(-1)?.[0]).toMatch(
			/record already exists; run yml-db update test two/,
		);
		expect(await run("delete", dir, "two")).toBe(0);
		expect(log.mock.calls.at(-1)?.[0]).toBe("deleted test/two");
		for (const args of [
			["get", dir, "two"],
			["delete", dir, "two"],
			["update", dir, "two", "{name: x}"],
		]) {
			expect(await run(...args)).toBe(1);
			expect(error.mock.calls.at(-1)?.[0]).toMatch(
				/record not found; run yml-db list test$/,
			);
		}
		expect(await run("create", dir, "bad\nid", "{name: x}")).toBe(1);
		expect(error.mock.calls.at(-1)?.[0]).toMatch(/invalid record ID/);
	});
});

describe("skills", () => {
	it("prints one skill, all skills, and rejects traversal", async () => {
		const output = vi.spyOn(console, "log").mockImplementation(() => {});
		expect(await run("skills", "commands")).toBe(0);
		expect(output.mock.calls.flat().join("\n")).toContain("# Commands");
		output.mockClear();
		expect(await run("skills")).toBe(0);
		const all = output.mock.calls.flat().join("\n");
		expect(all).toContain("# Table layout");
		expect(all).toContain("# Table prompts");
		output.mockClear();
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await run("skills", "../README")).toBe(1);
		const traversalOutput = [...output.mock.calls, ...error.mock.calls]
			.flat()
			.join("\n");
		expect(traversalOutput).not.toContain("# yml-db\n\nTyped");
	});
});
