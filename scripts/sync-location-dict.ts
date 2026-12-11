/**
 * Appends any newly discovered location slugs from the database (or a live
 * `/api/deals/locations` endpoint via `--url <url>`) to the end of
 * `frontend/features/search/location-dict.ts`.
 *
 * Existing entries and their indices are never modified or reordered.
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PrismaClient } from "@prisma/client";
import { KNOWN_LOCATIONS } from "../frontend/features/search/location-dict";

const DICT_PATH = resolve(
	import.meta.dir,
	"../frontend/features/search/location-dict.ts",
);

async function fetchLocationsFromApi(url: string): Promise<string[]> {
	const res = await fetch(url);
	if (!res.ok) {
		throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`);
	}
	const body = (await res.json()) as { data?: unknown };
	if (!Array.isArray(body.data)) {
		throw new Error(`Unexpected response shape from ${url}`);
	}
	return body.data.filter((x): x is string => typeof x === "string");
}

async function fetchLocationsFromDb(): Promise<string[]> {
	const prisma = new PrismaClient();
	try {
		const rows = await prisma.$queryRaw<{ location_name: string }[]>`
			SELECT DISTINCT location_name
			FROM "Property"
			WHERE location_name IS NOT NULL
			ORDER BY location_name ASC
		`;
		return rows.map((r) => r.location_name);
	} finally {
		await prisma.$disconnect();
	}
}

const urlFlagIdx = process.argv.indexOf("--url");
const apiUrl = urlFlagIdx >= 0 ? process.argv[urlFlagIdx + 1] : undefined;

const incoming = apiUrl
	? await fetchLocationsFromApi(apiUrl)
	: await fetchLocationsFromDb();

const existing = new Set<string>(KNOWN_LOCATIONS);
const additions = incoming
	.map((s) => s.trim())
	.filter((s) => s.length > 0 && s !== "__all__" && !existing.has(s));

if (additions.length === 0) {
	console.log(
		`location-dict.ts is already up to date (${KNOWN_LOCATIONS.length} locations).`,
	);
	process.exit(0);
}

const source = await readFile(DICT_PATH, "utf8");
const marker = "] as const;";
const markerIdx = source.indexOf(marker);
if (markerIdx === -1) {
	throw new Error(`Could not find '${marker}' in ${DICT_PATH}`);
}

const formattedAdditions = additions
	.map((slug) => `\t${JSON.stringify(slug)},`)
	.join("\n");

const updated = `${source.slice(0, markerIdx)}${formattedAdditions}\n${source.slice(markerIdx)}`;
await writeFile(DICT_PATH, updated, "utf8");

console.log(
	`Appended ${additions.length} new location(s) to location-dict.ts (total: ${KNOWN_LOCATIONS.length + additions.length}).`,
);
