import { z } from "zod";
export type TableResult = {
    checked: number;
    problems: string[];
};
export type Row<T> = {
    id: string;
    file: string;
    record: T;
};
export type Prompt = {
    name: string;
    description: string;
};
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
/** A Table name is kebab-case, so it never looks like a path. */
export declare const tableName: RegExp;
export declare function tableFrom<T>(schema: z.ZodType<T>, records: Record<string, T> | Iterable<readonly [string, T]>): Table<T>;
export declare function defineTable<T>(url: string, name: string, schema: z.ZodType<T>, options?: {
    check?: Check<T>;
}): Table<T>;
export declare function listPrompts(dir: string): Prompt[];
/** Imports a `_schema.ts`, which must default-export `defineTable(...)`. */
export declare function loadTable(schemaFile: string): Promise<Table<unknown>>;
export declare function checkTable(table: Table<unknown>): TableResult;
/**
 * Every `_schema.ts` under `root`. Skips `node_modules`, and names starting
 * with a dot unless `includeHidden` is set.
 */
export declare function findSchemas(root: string, { includeHidden }?: {
    includeHidden?: boolean;
}): string[];
/** One `yml-db.config.yml` entry; `file` is an absolute `_schema.ts` path. */
export type ConfigEntry = {
    name: string;
    file: string;
};
export declare function readConfig(configPath: string): ConfigEntry[];
/** Rewrites the `tables` list, sorted by name, keeping the file's comments. */
export declare function writeConfig(configPath: string, entries: ConfigEntry[]): void;
/** How the config differs from the tables found on disk. */
export declare function configProblems(configPath: string, config: ConfigEntry[], found: ConfigEntry[]): string[];
export {};
