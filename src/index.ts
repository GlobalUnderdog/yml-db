import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	Document,
	type Document as DocumentType,
	parse,
	parseDocument,
	stringify,
} from "yaml";
import { z } from "zod";

export type TableResult = { checked: number; problems: string[] };
export type Row<T> = { id: string; file: string; record: T };
export type Prompt = { name: string; description: string };
type Check<T> = (rows: T[]) => string[] | undefined;
export type Table<T> = {
	readonly name: string;
	readonly schema: z.ZodType<T>;
	readonly dir: string;
	[Symbol.iterator](): Iterator<Row<T>>;
	list(filter?: (record: T) => boolean): Row<T>[];
	get(id: string): T | undefined;
	create(id: string, record: T): void;
	update(id: string, patch: Partial<T>, unset?: (keyof T)[]): void;
	delete(id: string): void;
	rename(from: string, to: string): void;
	validate(): string[];
};

const recordFile = /^(.+)\.yml$/;
/** A Table name is kebab-case, so it never looks like a path. */
export const tableName = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const safeId = (id: string) =>
	id.length > 0 &&
	id !== "." &&
	id !== ".." &&
	!id.includes("/") &&
	!id.includes("\\") &&
	// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
	!/[\u0000-\u001f\u007f]/.test(id);
const issueText = (file: string, error: z.ZodError) =>
	error.issues.map(
		(i) => `${file}: ${i.path.join(".") || "(root)"}: ${i.message}`,
	);

export function tableFrom<T>(
	schema: z.ZodType<T>,
	records: Record<string, T> | Iterable<readonly [string, T]>,
): Table<T> {
	const values = new Map(
		Symbol.iterator in Object(records)
			? (records as Iterable<readonly [string, T]>)
			: Object.entries(records),
	);
	const validate = (value: unknown, id: string) => {
		const result = schema.safeParse(value);
		if (!result.success)
			throw new Error(issueText(`<memory>/${id}`, result.error).join("\\n"));
		return result.data;
	};
	const table: Table<T> = {
		name: "<memory>",
		schema,
		dir: "<memory>",
		[Symbol.iterator]() {
			return [...values]
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([id, value]) => ({
					id,
					file: `<memory>/${id}.yml`,
					record: validate(value, id),
				}))
				[Symbol.iterator]();
		},
		list(filter) {
			const rows = [...table];
			return filter ? rows.filter((row) => filter(row.record)) : rows;
		},
		get(id) {
			return values.has(id) ? validate(values.get(id), id) : undefined;
		},
		create(id, record) {
			if (values.has(id))
				throw new Error(`<memory>/${id}: record already exists`);
			values.set(id, validate(record, id));
		},
		update(id, patch, unset = []) {
			const old = table.get(id);
			if (!old) throw new Error(`<memory>/${id}: record not found`);
			const clean = Object.fromEntries(
				Object.entries(patch as object).filter(
					([, value]) => value !== undefined,
				),
			);
			const next = { ...(old as object), ...clean } as Record<string, unknown>;
			for (const key of unset) delete next[String(key)];
			values.set(id, validate(next, id));
		},
		delete(id) {
			if (!values.delete(id))
				throw new Error(`<memory>/${id}: record not found`);
		},
		rename(from, to) {
			if (!values.has(from))
				throw new Error(`<memory>/${from}: record not found`);
			if (values.has(to))
				throw new Error(`<memory>/${to}: record already exists`);
			values.set(to, values.get(from) as T);
			values.delete(from);
		},
		validate() {
			const problems: string[] = [];
			for (const [id, value] of values) {
				try {
					validate(value, id);
				} catch (error) {
					problems.push(error instanceof Error ? error.message : String(error));
				}
			}
			return problems;
		},
	};
	return table;
}

export function defineTable<T>(
	url: string,
	name: string,
	schema: z.ZodType<T>,
	options: { check?: Check<T> } = {},
): Table<T> {
	if (!tableName.test(name))
		throw new Error(`invalid table name: ${name} (expected kebab-case)`);
	const dir = dirname(fileURLToPath(url));
	const db = join(dir, "db");
	const files = () =>
		existsSync(db)
			? readdirSync(db)
					.filter((f) => recordFile.test(f))
					.sort()
			: [];
	const read = (file: string): T => {
		let data: unknown;
		try {
			data = parse(readFileSync(file, "utf8"));
		} catch (error) {
			throw new Error(`${file}: ${(error as Error).message}`);
		}
		const result = schema.safeParse(data);
		if (!result.success)
			throw new Error(issueText(file, result.error).join("\n"));
		return result.data;
	};
	const rows = (): Row<T>[] =>
		files().map((name) => ({
			id: name.replace(/\.yml$/, ""),
			file: join(db, name),
			record: read(join(db, name)),
		}));
	const pathFor = (id: string) => {
		if (!safeId(id)) throw new Error(`invalid record ID: ${id}`);
		return join(db, `${id}.yml`);
	};
	const write = (file: string, value: T, document?: DocumentType) => {
		const result = schema.safeParse(value);
		if (!result.success)
			throw new Error(issueText(file, result.error).join("\n"));
		mkdirSync(db, { recursive: true });
		const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
		try {
			writeFileSync(temp, document ? String(document) : stringify(result.data));
			renameSync(temp, file);
		} finally {
			if (existsSync(temp)) unlinkSync(temp);
		}
	};
	const table: Table<T> = {
		name,
		schema,
		dir,
		[Symbol.iterator]() {
			return rows()[Symbol.iterator]();
		},
		list(filter) {
			return filter ? rows().filter((r) => filter(r.record)) : rows();
		},
		get(id) {
			const file = pathFor(id);
			return existsSync(file) ? read(file) : undefined;
		},
		create(id, record) {
			const file = pathFor(id);
			if (existsSync(file)) throw new Error(`${file}: record already exists`);
			const result = schema.safeParse(record);
			if (!result.success)
				throw new Error(issueText(file, result.error).join("\n"));
			write(file, result.data, new Document(result.data));
		},
		update(id, patch, unset = []) {
			const file = pathFor(id);
			if (!existsSync(file)) throw new Error(`${file}: record not found`);
			const old = read(file);
			const clean = Object.fromEntries(
				Object.entries(patch as object).filter(([, v]) => v !== undefined),
			) as Partial<T>;
			const conflict = unset.filter((key) => Object.hasOwn(clean, key));
			if (conflict.length)
				throw new Error(
					`cannot patch and unset the same field: ${conflict.join(", ")}`,
				);
			const next = { ...(old as object), ...(clean as object) } as T;
			for (const key of unset)
				delete (next as Record<string, unknown>)[String(key)];
			const result = schema.safeParse(next);
			if (!result.success)
				throw new Error(issueText(file, result.error).join("\n"));
			const doc = parseDocument(readFileSync(file, "utf8"));
			for (const key of Object.keys(old as object))
				if (!(key in (next as object))) doc.delete(key);
			for (const [key, value] of Object.entries(clean)) doc.set(key, value);
			write(file, result.data, doc);
		},
		delete(id) {
			const file = pathFor(id);
			if (!existsSync(file)) throw new Error(`${file}: record not found`);
			unlinkSync(file);
		},
		rename(from, to) {
			const source = pathFor(from);
			const target = pathFor(to);
			if (!existsSync(source)) throw new Error(`${source}: record not found`);
			read(source);
			if (existsSync(target))
				throw new Error(`${target}: record already exists`);
			mkdirSync(db, { recursive: true });
			renameSync(source, target);
		},
		validate() {
			const problems: string[] = [];
			const valid: T[] = [];
			for (const name of files()) {
				const file = join(db, name);
				try {
					valid.push(read(file));
				} catch (e) {
					problems.push(e instanceof Error ? e.message : String(e));
				}
			}
			if (options.check) problems.push(...(options.check(valid) ?? []));
			return problems;
		},
	};
	return table;
}

const isTable = (value: unknown): value is Table<unknown> =>
	!!value &&
	typeof value === "object" &&
	"name" in value &&
	"schema" in value &&
	"dir" in value &&
	typeof (value as Table<unknown>).list === "function" &&
	typeof (value as Table<unknown>).validate === "function";

const promptDescription = (contents: string): string | undefined => {
	const frontMatter = contents.match(
		/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/,
	)?.[1];
	const value = frontMatter?.match(/^description:\s*(.*?)\s*$/m)?.[1].trim();
	if (!value) return undefined;
	return /^(['"])(.*)\1$/.exec(value)?.[2] ?? value;
};

/**
 * Each Table Prompt, relative to `prompts/`: `<name>.md`, or `<name>/README.md`
 * for a prompt with supporting files beside it (which are not prompts).
 */
const promptFiles = (dir: string): string[] => {
	const promptsDir = join(dir, "prompts");
	if (!existsSync(promptsDir)) return [];
	return readdirSync(promptsDir, { withFileTypes: true })
		.flatMap((entry) => {
			if (entry.isFile() && entry.name.endsWith(".md")) return [entry.name];
			const readme = join(entry.name, "README.md");
			return entry.isDirectory() && existsSync(join(promptsDir, readme))
				? [readme]
				: [];
		})
		.sort();
};

const promptName = (file: string) =>
	file.replace(/\/README\.md$/, "").replace(/\.md$/, "");

export function listPrompts(dir: string): Prompt[] {
	const promptsDir = join(dir, "prompts");
	return promptFiles(dir).map((file) => {
		const description = promptDescription(
			readFileSync(join(promptsDir, file), "utf8"),
		);
		if (!description)
			throw new Error(
				`${join(promptsDir, file)}: missing non-empty description front matter`,
			);
		return { name: promptName(file), description };
	});
}

const promptProblems = (dir: string): string[] => {
	const promptsDir = join(dir, "prompts");
	return promptFiles(dir).flatMap((file) =>
		promptDescription(readFileSync(join(promptsDir, file), "utf8"))
			? []
			: [
					`${join(promptsDir, file)}: missing non-empty description front matter`,
				],
	);
};

/** Imports a `_schema.ts`, which must default-export `defineTable(...)`. */
export async function loadTable(schemaFile: string): Promise<Table<unknown>> {
	const file = resolve(schemaFile);
	if (!existsSync(file)) throw new Error(`${schemaFile}: not found`);
	const url = pathToFileURL(file).href;
	const imported = (
		process.features.typescript
			? await import(url)
			: await (await import("tsx/esm/api")).tsImport(url, import.meta.url)
	) as { default: unknown };
	const candidate = imported.default;
	const exported =
		candidate && typeof candidate === "object" && "default" in candidate
			? candidate.default
			: candidate;
	if (!isTable(exported))
		throw new Error(
			`${schemaFile}: default export must be defineTable(import.meta.url, name, schema)`,
		);
	return exported;
}

export function checkTable(table: Table<unknown>): TableResult {
	const db = join(table.dir, "db");
	if (!existsSync(db))
		return { checked: 0, problems: [`${table.dir}: no db directory`] };
	const checked = readdirSync(db).filter((f) => recordFile.test(f)).length;
	return {
		checked,
		problems: [...table.validate(), ...promptProblems(table.dir)],
	};
}

/**
 * Every `_schema.ts` under `root`. Skips `node_modules`, and names starting
 * with a dot unless `includeHidden` is set.
 */
export function findSchemas(
	root: string,
	{ includeHidden = false }: { includeHidden?: boolean } = {},
): string[] {
	const found: string[] = [];
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.name.startsWith(".") && !includeHidden) continue;
			const path = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (entry.name !== "node_modules") walk(path);
			} else if (entry.isFile() && entry.name === "_schema.ts")
				found.push(path);
		}
	};
	walk(resolve(root));
	return found.sort();
}

/** One `yml-db.config.yml` entry; `file` is an absolute `_schema.ts` path. */
export type ConfigEntry = { name: string; file: string };

const configSchema = z.strictObject({
	tables: z.array(
		z.strictObject({
			name: z.string().regex(tableName, "expected a kebab-case table name"),
			file: z.string().min(1),
		}),
	),
});

export function readConfig(configPath: string): ConfigEntry[] {
	if (!existsSync(configPath))
		throw new Error(`${configPath}: config file not found`);
	const result = configSchema.safeParse(
		parse(readFileSync(configPath, "utf8")),
	);
	if (!result.success)
		throw new Error(`${configPath}: ${z.prettifyError(result.error)}`);
	const names = new Set<string>();
	return result.data.tables.map(({ name, file }) => {
		if (names.has(name))
			throw new Error(`${configPath}: duplicate table name: ${name}`);
		names.add(name);
		return { name, file: resolve(dirname(configPath), file) };
	});
}

/** Rewrites the `tables` list, sorted by name, keeping the file's comments. */
export function writeConfig(configPath: string, entries: ConfigEntry[]): void {
	const doc = existsSync(configPath)
		? parseDocument(readFileSync(configPath, "utf8"))
		: new Document({});
	doc.set(
		"tables",
		[...entries]
			.sort((a, b) => a.name.localeCompare(b.name))
			.map(({ name, file }) => ({
				name,
				file: relative(dirname(configPath), file).split(sep).join("/"),
			})),
	);
	writeFileSync(configPath, String(doc));
}

/** How the config differs from the tables found on disk. */
export function configProblems(
	configPath: string,
	config: ConfigEntry[],
	found: ConfigEntry[],
): string[] {
	const problems: string[] = [];
	for (const table of found) {
		const entry = config.find((e) => e.file === table.file);
		if (!entry)
			problems.push(
				`${configPath}: missing table ${table.name} (${table.file})`,
			);
		else if (entry.name !== table.name)
			problems.push(
				`${configPath}: ${table.file} is named ${table.name}, not ${entry.name}`,
			);
	}
	for (const entry of config)
		if (!existsSync(entry.file))
			problems.push(`${configPath}: ${entry.name}: ${entry.file} not found`);
	return problems;
}
