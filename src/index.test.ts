import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTable } from "./index.ts";

const schema = z.object({
	name: z.string(),
	nested: z.object({ a: z.number() }),
	nullable: z.string().nullable(),
});
const record = { name: "old", nested: { a: 1 }, nullable: "value" };

it("applies top-level patches and preserves YAML comments", () => {
	const dir = mkdtempSync(join(tmpdir(), "yml-db-"));
	const table = defineTable(
		pathToFileURL(join(dir, "_schema.ts")).href,
		"test",
		schema,
	);
	table.create("one", record);
	writeFileSync(
		join(dir, "db", "one.yml"),
		"# keep\nname: old\nnested: {a: 1}\nnullable: value\n",
	);
	table.update("one", { nested: { a: 2 }, nullable: null });
	expect(table.get("one")).toEqual({
		name: "old",
		nested: { a: 2 },
		nullable: null,
	});
	expect(readFileSync(join(dir, "db", "one.yml"), "utf8")).toContain("# keep");
});

describe("CRUD failures and ordering", () => {
	it("rejects duplicate IDs, invalid IDs, missing updates, and missing deletes", () => {
		const dir = mkdtempSync(join(tmpdir(), "yml-db-"));
		const table = defineTable(
			pathToFileURL(join(dir, "_schema.ts")).href,
			"test",
			schema,
		);
		table.create("one", record);
		expect(() => table.create("one", record)).toThrow(/already exists/);
		expect(() => table.create("bad/id", record)).toThrow(/invalid record ID/);
		expect(() => table.update("missing", {}, [])).toThrow(/not found/);
		expect(() => table.delete("missing")).toThrow(/not found/);
	});

	it("lists records sorted by ID and rejects invalid rename sources", () => {
		const dir = mkdtempSync(join(tmpdir(), "yml-db-"));
		const table = defineTable(
			pathToFileURL(join(dir, "_schema.ts")).href,
			"test",
			schema,
		);
		table.create("z", record);
		table.create("a", record);
		expect(table.list().map((row) => row.id)).toEqual(["a", "z"]);
		writeFileSync(join(dir, "db", "bad.yml"), "name: [");
		expect(() => table.rename("bad", "moved")).toThrow(
			join(dir, "db", "bad.yml"),
		);
	});
});

describe("validation and conflicts", () => {
	it("rejects patch and unset together without changing the file", () => {
		const dir = mkdtempSync(join(tmpdir(), "yml-db-"));
		const table = defineTable(
			pathToFileURL(join(dir, "_schema.ts")).href,
			"test",
			schema,
		);
		table.create("one", record);
		expect(() => table.update("one", { name: "new" }, ["name"])).toThrow(
			/patch and unset/,
		);
		expect(table.get("one")).toEqual(record);
	});
});
